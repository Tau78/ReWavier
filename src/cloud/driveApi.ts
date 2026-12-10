import { File } from 'expo-file-system';
import * as LegacyFS from 'expo-file-system/legacy';

import {
  DRIVE_LIST_TIMEOUT_MS,
  DriveSlowError,
  isAbortError,
  isDriveSlowError,
} from '../domain/albumRefresh';
import { DownloadPausedError, isDownloadPausedError } from '../domain/collectionDownloadVisual';
import { ensureParentDirAsync, toFileUri } from '../files/fsSafe';
import { throwIfDownloadPaused, useDownloadProgressStore } from '../store/downloadProgressStore';

import { googleTokenCanListSharedDrives, googleTokenHasDriveScope } from '../auth/googleAuthResult';
import { flagDriveReconnectNeeded } from './driveAuthHealth';
import { getValidGoogleAccessToken, loadGoogleAuth } from '../auth/googleToken';
import { inboxDirectory } from '../files/libraryPaths';
import { folderBelongsOnSharedTab, parseDriveFolderLink } from './driveFolderLink';
import { roleFromDriveCapabilities, type FolderRole } from '../domain/folderRole';
import {
  SHARED_DRIVES_SIDECAR_NAME,
  isSharedDrivePinId,
  loadPinnedSharedDrives,
  parseSharedDriveCatalog,
  rememberSharedDrives,
  savePinnedSharedDrives,
  serializeSharedDriveCatalog,
  scrubSharedDrivePins,
  sortSharedDriveEntries,
  type SharedDrivePin,
} from './sharedDriveCatalog';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_FIELDS =
  'id,name,mimeType,modifiedTime,md5Checksum,size,driveId,shortcutDetails(targetId,targetMimeType)';
const DRIVE_CHILD_FIELDS =
  'nextPageToken,files(id,name,mimeType,modifiedTime,md5Checksum,size,driveId,shortcutDetails(targetId,targetMimeType))';
const DRIVE_SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
/** Absolute ceiling for one file download. */
const DOWNLOAD_HARD_MS = 12 * 60_000;
const DOWNLOAD_TOO_SLOW = 'Drive ci ha messo troppo. Riprova.';

export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  md5Checksum?: string;
  size?: string;
  /** Present on items that live in a Shared Drive. */
  driveId?: string;
  ownedByMe?: boolean;
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
};

export function isDriveFolder(file: Pick<DriveFile, 'mimeType'>): boolean {
  return file.mimeType === DRIVE_FOLDER_MIME;
}

/** Follow a Drive shortcut so import downloads the real audio/cover. */
export function resolveDriveShortcut(file: DriveFile): DriveFile {
  const targetId = file.shortcutDetails?.targetId?.trim();
  if (file.mimeType !== DRIVE_SHORTCUT_MIME || !targetId) {
    return file;
  }
  return {
    ...file,
    id: targetId,
    mimeType: file.shortcutDetails?.targetMimeType || file.mimeType,
  };
}

async function token(): Promise<string> {
  return getValidGoogleAccessToken();
}

function driveErrorMessage(status: number): string {
  if (status === 401) {
    return 'Sessione Google scaduta. Accedi di nuovo con Google.';
  }
  if (status === 403) {
    return 'ReWavier non vede le cartelle. Esci e entra di nuovo con Google.';
  }
  return 'Drive non ha aperto le cartelle. Riprova tra poco.';
}

function throwDriveHttpError(status: number, kind: 'json' | 'media' = 'json'): never {
  if (status === 401 || status === 403) {
    flagDriveReconnectNeeded();
  }
  if (kind === 'media') {
    throw mediaDownloadError(status);
  }
  throw new Error(driveErrorMessage(status));
}

/** Parse Drive JSON after HTTP ok. Never throws SyntaxError — sync/import can catch this. */
async function safeJsonParse<T>(response: Response, context: string): Promise<T> {
  const raw = (await response.text()).trim();
  if (!raw) {
    throw new Error(`Drive ${context}: risposta vuota dopo HTTP ok.`);
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`Drive ${context}: risposta non JSON dopo HTTP ok.`);
  }
}

async function fetchDriveOnce(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (isAbortError(error) || controller.signal.aborted) {
      throw new DriveSlowError();
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDrive(url: string, init: RequestInit, timeoutMs = DRIVE_LIST_TIMEOUT_MS): Promise<Response> {
  try {
    return await fetchDriveOnce(url, init, timeoutMs);
  } catch (error) {
    if (isDriveSlowError(error)) {
      return fetchDriveOnce(url, init, timeoutMs);
    }
    throw error;
  }
}

async function driveGet<T>(path: string): Promise<T> {
  const call = async (access: string) =>
    fetchDrive(`${DRIVE}${path}`, {
      headers: { Authorization: `Bearer ${access}` },
    });
  let response = await call(await token());
  if (response.status === 401) {
    response = await call(await getValidGoogleAccessToken(true));
  }
  if (!response.ok) {
    throwDriveHttpError(response.status);
  }
  return safeJsonParse<T>(response, `GET ${path}`);
}

export async function hasDriveToken(): Promise<boolean> {
  const auth = await loadGoogleAuth();
  if (!auth?.accessToken) {
    return false;
  }
  if (!auth.scope) {
    return false;
  }
  return (
    googleTokenHasDriveScope(auth.scope) && googleTokenCanListSharedDrives(auth.scope)
  );
}

function nameContainsFilter(query?: string): string {
  const needle = query?.trim();
  if (!needle) {
    return '';
  }
  return ` and name contains '${needle.replace(/'/g, "\\'")}'`;
}

export async function listDriveFolders(query?: string): Promise<DriveFile[]> {
  const q = encodeURIComponent(
    `mimeType = 'application/vnd.google-apps.folder' and trashed = false and 'me' in owners${nameContainsFilter(query)}`,
  );
  const fields = 'files(id,name,mimeType,modifiedTime)';
  const mine = `/files?q=${q}&pageSize=40&fields=${fields}&orderBy=${encodeURIComponent('modifiedTime desc')}&corpora=user`;
  const files = (await driveGet<{ files?: DriveFile[] }>(mine)).files ?? [];
  return [...files].sort((a, b) => (b.modifiedTime ?? '').localeCompare(a.modifiedTime ?? ''));
}

export type SharedDriveKind = 'shared-drive' | 'shared-folder';

export type SharedDriveEntry = DriveFile & { sharedKind: SharedDriveKind };

function sharedKindFor(file: Pick<DriveFile, 'id' | 'driveId'>): SharedDriveKind {
  return file.driveId && file.driveId === file.id ? 'shared-drive' : 'shared-folder';
}

function entryFromPin(pin: SharedDrivePin): SharedDriveEntry {
  return {
    id: pin.id,
    name: pin.name,
    mimeType: DRIVE_FOLDER_MIME,
    driveId: pin.id,
    sharedKind: 'shared-drive',
  };
}

/** Prefer the Shared Drive’s own name, not a nested album folder like «#Album». */
async function getSharedDriveName(id: string): Promise<string> {
  try {
    const data = await driveGet<{ name?: string }>(
      `/drives/${encodeURIComponent(id)}?fields=name`,
    );
    const fromDrives = data.name?.trim() ?? '';
    if (fromDrives) {
      return fromDrives;
    }
  } catch {
    // fall through — some tokens only answer via files.get
  }
  const file = await getDriveFile(id);
  if (file?.name?.trim() && (!file.driveId || file.driveId === file.id)) {
    return file.name.trim();
  }
  return '';
}

async function withDriveRootNames(pins: SharedDrivePin[]): Promise<SharedDrivePin[]> {
  const out: SharedDrivePin[] = [];
  const seen = new Set<string>();
  for (const pin of pins) {
    const id = pin.id.trim();
    if (!isSharedDrivePinId(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const name = (await getSharedDriveName(id)) || pin.name.trim();
    if (!name) {
      continue;
    }
    out.push({ id, name });
  }
  return out;
}

async function driveGetText(path: string): Promise<string> {
  const call = async (access: string) =>
    fetchDrive(`${DRIVE}${path}`, {
      headers: { Authorization: `Bearer ${access}` },
    });
  let response = await call(await token());
  if (response.status === 401) {
    response = await call(await getValidGoogleAccessToken(true));
  }
  if (!response.ok) {
    throwDriveHttpError(response.status);
  }
  return (await response.text()).trim();
}

async function findSharedDrivesSidecar(): Promise<DriveFile | null> {
  const q = encodeURIComponent(`name = '${SHARED_DRIVES_SIDECAR_NAME}' and trashed = false`);
  const files = await listFoldersQuiet(
    `/files?q=${q}&pageSize=1&fields=files(id,name)&corpora=user&orderBy=${encodeURIComponent('modifiedTime desc')}`,
  );
  return files[0] ?? null;
}

async function readSharedDrivesSidecar(): Promise<SharedDrivePin[]> {
  try {
    const file = await findSharedDrivesSidecar();
    if (!file) {
      return [];
    }
    const raw = await driveGetText(`/files/${encodeURIComponent(file.id)}?alt=media`);
    if (!raw) {
      return [];
    }
    return scrubSharedDrivePins(parseSharedDriveCatalog(JSON.parse(raw) as unknown));
  } catch {
    return [];
  }
}

async function writeSharedDrivesSidecar(pins: SharedDrivePin[]): Promise<void> {
  if (pins.length === 0) {
    return;
  }
  const tmp = new File(inboxDirectory(), 'shared-drives-sidecar.json');
  try {
    tmp.write(serializeSharedDriveCatalog(pins));
    const existing = await findSharedDrivesSidecar();
    if (existing) {
      await updateDriveFileMedia(existing.id, tmp.uri, 'application/json');
    } else {
      await uploadDriveFile({
        name: SHARED_DRIVES_SIDECAR_NAME,
        folderId: 'root',
        fileUri: tmp.uri,
        mimeType: 'application/json',
      });
    }
  } catch {
    // drive.file may not write this file; the list on the phone still works.
  } finally {
    try {
      if (tmp.exists) {
        tmp.delete();
      }
    } catch {
      // temp
    }
  }
}

function persistSharedDrivesInBackground(pins: SharedDrivePin[], mode: 'merge' | 'replace' = 'merge'): void {
  if (pins.length === 0) {
    return;
  }
  const save = mode === 'replace' ? savePinnedSharedDrives(pins) : rememberSharedDrives(pins);
  void save.then((merged) => writeSharedDrivesSidecar(merged)).catch(() => undefined);
}

/** Remember a Shared Drive root so Drive Condivisi lists it like on iPhone.
 * Never store a nested folder name (es. «#Album») as the Shared Drive label. */
export async function rememberSharedDriveFromFolder(
  folder: Pick<DriveFile, 'id' | 'name' | 'driveId'> & { sharedKind?: SharedDriveKind },
): Promise<void> {
  const driveId =
    folder.driveId ||
    (folder.sharedKind === 'shared-drive' ? folder.id : undefined);
  if (!driveId || !isSharedDrivePinId(driveId)) {
    return;
  }
  let name = await getSharedDriveName(driveId);
  if (!name && folder.id === driveId && folder.name.trim()) {
    name = folder.name.trim();
  }
  if (!name) {
    return;
  }
  const merged = await rememberSharedDrives([{ id: driveId, name }]);
  void writeSharedDrivesSidecar(merged).catch(() => undefined);
}

async function listFoldersQuiet(path: string): Promise<DriveFile[]> {
  try {
    return (await driveGet<{ files?: DriveFile[] }>(path)).files ?? [];
  } catch {
    return [];
  }
}

async function listDriveRootsQuiet(
  path: string,
  key: 'drives' | 'teamDrives',
): Promise<{ pins: SharedDrivePin[]; next?: string }> {
  try {
    const data = await driveGet<
      Record<string, { id?: string; name?: string }[] | undefined> & { nextPageToken?: string }
    >(path);
    const rows = data[key] ?? [];
    return {
      pins: rows
        .filter((drive): drive is { id: string; name: string } => Boolean(drive.id && drive.name))
        .map((drive) => ({ id: drive.id, name: drive.name })),
      next: data.nextPageToken,
    };
  } catch {
    return { pins: [] };
  }
}

/**
 * iPhone: GET /drives then filter names in the app.
 * Do not send `name contains` — Android tokens often return [] for that variant.
 * `hidden = false` is the default Shared Drives view on drive.google.com.
 */
async function listAllSharedDriveRoots(): Promise<SharedDrivePin[]> {
  const out: SharedDrivePin[] = [];
  const seen = new Set<string>();
  let page: string | undefined;
  const hiddenQ = `&q=${encodeURIComponent('hidden = false')}`;
  for (let i = 0; i < 10; i += 1) {
    const tokenParam = page ? `&pageToken=${encodeURIComponent(page)}` : '';
    let batch = await listDriveRootsQuiet(
      `/drives?pageSize=50&fields=nextPageToken,drives(id,name)${hiddenQ}${tokenParam}`,
      'drives',
    );
    if (batch.pins.length === 0 && !page) {
      batch = await listDriveRootsQuiet(
        `/drives?pageSize=50&fields=nextPageToken,drives(id,name)${tokenParam}`,
        'drives',
      );
    }
    if (batch.pins.length === 0 && !page) {
      batch = await listDriveRootsQuiet(
        `/teamdrives?pageSize=50&fields=nextPageToken,teamDrives(id,name)${tokenParam}`,
        'teamDrives',
      );
    }
    for (const pin of batch.pins) {
      if (seen.has(pin.id)) {
        continue;
      }
      seen.add(pin.id);
      out.push(pin);
    }
    page = batch.next;
    if (!page) {
      break;
    }
  }
  return out;
}

/** When /drives is empty, recover Shared Drive roots from folders that have driveId. */
async function inferSharedDriveRoots(nameQuery?: string): Promise<SharedDrivePin[]> {
  const name = nameContainsFilter(nameQuery);
  const folderQ = encodeURIComponent(
    `mimeType = 'application/vnd.google-apps.folder' and trashed = false${name}`,
  );
  const anyQ = encodeURIComponent(`trashed = false${name}`);
  const fields = 'files(id,name,driveId,ownedByMe)';
  const extra = '&supportsAllDrives=true&includeItemsFromAllDrives=true';
  const [allFolders, userFolders, anyFiles] = await Promise.all([
    listFoldersQuiet(`/files?q=${folderQ}&pageSize=100&fields=${fields}${extra}&corpora=allDrives`),
    listFoldersQuiet(`/files?q=${folderQ}&pageSize=100&fields=${fields}${extra}&corpora=user`),
    listFoldersQuiet(`/files?q=${anyQ}&pageSize=100&fields=${fields}${extra}&corpora=allDrives`),
  ]);
  const files = [...allFolders, ...userFolders, ...anyFiles];
  const byId = new Map<string, string>();
  for (const file of files) {
    if (!file.driveId) {
      continue;
    }
    if (file.id === file.driveId && file.name) {
      byId.set(file.driveId, file.name);
    } else if (!byId.has(file.driveId)) {
      byId.set(file.driveId, '');
    }
  }
  const unnamed = [...byId.entries()].filter(([, name]) => !name).map(([id]) => id);
  const named = await Promise.all(
    unnamed.map(async (id) => {
      const meta = await getDriveFile(id);
      return [id, meta?.name ?? ''] as const;
    }),
  );
  for (const [id, name] of named) {
    if (name) {
      byId.set(id, name);
    }
  }
  const pins: SharedDrivePin[] = [];
  for (const [id, name] of byId) {
    if (name) {
      pins.push({ id, name });
    }
  }
  return pins;
}

const SHARED_FOLDER_FIELDS = 'files(id,name,mimeType,modifiedTime,driveId,ownedByMe)';

/** iPhone: folders someone shared with you (not a Team Drive root). */
async function listSharedWithMeFolders(query?: string): Promise<DriveFile[]> {
  const q = encodeURIComponent(
    `mimeType = 'application/vnd.google-apps.folder' and trashed = false and sharedWithMe = true${nameContainsFilter(query)}`,
  );
  return listFoldersQuiet(
    `/files?q=${q}&pageSize=40&fields=${SHARED_FOLDER_FIELDS}&supportsAllDrives=true&includeItemsFromAllDrives=true`,
  );
}

/** Shared Drives (team) plus folders someone shared with you — same list as iPhone. */
export async function listSharedDriveEntries(
  query?: string,
  extras?: { knownDrives?: SharedDrivePin[] },
): Promise<SharedDriveEntry[]> {
  const rawQuery = query?.trim() ?? '';
  const needle = rawQuery.toLowerCase();
  const linkId = rawQuery ? parseDriveFolderLink(rawQuery) : null;
  const matches = (name: string) => !needle || Boolean(linkId) || name.toLowerCase().includes(needle);

  const seen = new Set<string>();
  const out: SharedDriveEntry[] = [];
  const push = (entry: SharedDriveEntry) => {
    if (seen.has(entry.id) || !matches(entry.name)) {
      return;
    }
    seen.add(entry.id);
    out.push(entry);
  };

  if (linkId) {
    const file = await getDriveFile(linkId);
    if (file && isDriveFolder(file)) {
      push({ ...file, sharedKind: sharedKindFor(file) });
      void rememberSharedDriveFromFolder(file);
    }
    return out;
  }

  const namedPinned = await withDriveRootNames([
    ...(await loadPinnedSharedDrives()),
    ...(extras?.knownDrives ?? []),
  ]);
  for (const pin of namedPinned) {
    push(entryFromPin(pin));
  }
  if (!needle && namedPinned.length > 0) {
    persistSharedDrivesInBackground(namedPinned);
  }

  let fromApi = await listAllSharedDriveRoots();
  if (fromApi.length === 0) {
    fromApi = await inferSharedDriveRoots(rawQuery || undefined);
  }
  for (const drive of fromApi) {
    push(entryFromPin(drive));
  }

  if (fromApi.length > 0) {
    persistSharedDrivesInBackground(fromApi, rawQuery ? 'merge' : 'replace');
  } else if (namedPinned.length === 0) {
    const remote = await readSharedDrivesSidecar();
    for (const pin of remote) {
      push(entryFromPin(pin));
    }
    persistSharedDrivesInBackground(remote);
  } else {
    void readSharedDrivesSidecar()
      .then((remote) => persistSharedDrivesInBackground(remote))
      .catch(() => undefined);
  }

  const namedFoldersP = needle
    ? listFoldersQuiet(
        `/files?q=${encodeURIComponent(
          `mimeType = 'application/vnd.google-apps.folder' and trashed = false${nameContainsFilter(rawQuery)}`,
        )}&pageSize=40&fields=${SHARED_FOLDER_FIELDS}&supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=allDrives`,
      )
    : Promise.resolve([] as DriveFile[]);
  const [fromNamed, fromSharedWithMe] = await Promise.all([
    namedFoldersP,
    listSharedWithMeFolders(rawQuery || undefined),
  ]);
  const listed = [...fromNamed, ...fromSharedWithMe].filter(folderBelongsOnSharedTab);
  for (const folder of listed) {
    // Nested folders inside a Shared Drive (es. «#Album» in DPB) are not drives —
    // listing them here made Android show «#Album» as if it were the Shared Drive.
    if (folder.driveId && folder.id !== folder.driveId) {
      continue;
    }
    push({ ...folder, sharedKind: sharedKindFor(folder) });
  }

  return sortSharedDriveEntries(out);
}

export async function fetchFolderRole(folderId: string): Promise<FolderRole> {
  const fields = 'ownedByMe,capabilities(canEdit,canComment)';
  const data = await driveGet<{
    ownedByMe?: boolean;
    capabilities?: { canEdit?: boolean; canComment?: boolean };
  }>(
    `/files/${encodeURIComponent(folderId)}?fields=${encodeURIComponent(fields)}&supportsAllDrives=true`,
  );
  return roleFromDriveCapabilities(data);
}

export type DrivePermissionPerson = {
  email?: string;
  displayName?: string;
  role?: string;
};

/** People shared on this folder (email when Drive returns it). Soft-fails to []. */
export async function listFolderPermissionPeople(
  folderId: string,
): Promise<DrivePermissionPerson[]> {
  try {
    const fields = 'permissions(id,type,role,emailAddress,displayName)';
    const data = await driveGet<{
      permissions?: Array<{
        type?: string;
        role?: string;
        emailAddress?: string;
        displayName?: string;
      }>;
    }>(
      `/files/${encodeURIComponent(folderId)}/permissions?supportsAllDrives=true&fields=${encodeURIComponent(fields)}`,
    );
    const out: DrivePermissionPerson[] = [];
    for (const row of data.permissions ?? []) {
      if (row.type === 'anyone' || row.type === 'domain') {
        continue;
      }
      const email = row.emailAddress?.trim().toLowerCase();
      const displayName = row.displayName?.trim();
      if (!email && !displayName) {
        continue;
      }
      out.push({ email, displayName, role: row.role });
    }
    return out;
  } catch {
    return [];
  }
}

export async function getDriveFile(fileId: string): Promise<DriveFile | null> {
  try {
    const file = await driveGet<DriveFile>(
      `/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(DRIVE_FIELDS)}`,
    );
    return resolveDriveShortcut(file);
  } catch {
    return null;
  }
}

export async function createDriveFolder(name: string, parentId?: string): Promise<DriveFile> {
  const body: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) {
    body.parents = [parentId];
  }
  const call = async (access: string) =>
    fetch(`${DRIVE}/files?supportsAllDrives=true&fields=${encodeURIComponent(DRIVE_FIELDS)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${access}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify(body),
    });
  let response = await call(await token());
  if (response.status === 401) {
    response = await call(await getValidGoogleAccessToken(true));
  }
  if (!response.ok) {
    throwDriveHttpError(response.status);
  }
  return safeJsonParse<DriveFile>(response, 'createFolder');
}

export async function findFolderByName(name: string): Promise<DriveFile | null> {
  const [mine, shared] = await Promise.all([listDriveFolders(name), listSharedDriveEntries(name)]);
  const folders = [...mine, ...shared];
  const lower = name.trim().toLowerCase();
  return folders.find((folder) => folder.name.toLowerCase() === lower) ?? folders[0] ?? null;
}

/** Cap on Drive list pages per folder (100 files/page → 800 max). */
const FOLDER_MAX_PAGES = 8;

export type DriveFolderChildrenResult = {
  files: DriveFile[];
  /** True when listing stopped at FOLDER_MAX_PAGES with more pages left. */
  truncated: boolean;
};

async function listFolderChildrenWithExtra(
  folderId: string,
  extra: string,
): Promise<DriveFolderChildrenResult> {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const files: DriveFile[] = [];
  let page: string | undefined;
  for (let i = 0; i < FOLDER_MAX_PAGES; i += 1) {
    const tokenParam = page ? `&pageToken=${encodeURIComponent(page)}` : '';
    const data = await driveGet<{ files?: DriveFile[]; nextPageToken?: string }>(
      `/files?q=${q}&pageSize=100&fields=${DRIVE_CHILD_FIELDS}&supportsAllDrives=true&includeItemsFromAllDrives=true${extra}${tokenParam}`,
    );
    files.push(...(data.files ?? []).map(resolveDriveShortcut));
    page = data.nextPageToken;
    if (!page) {
      break;
    }
  }
  return { files, truncated: Boolean(page) };
}

export async function listFolderChildren(
  folderId: string,
  options?: { sharedDriveId?: string },
): Promise<DriveFolderChildrenResult> {
  const first = await listFolderChildrenWithExtra(folderId, '');
  if (first.files.length > 0) {
    return first;
  }
  // Empty page is common on Shared Drives / shared-with-me, especially on Android
  // after resume when corpora defaults miss the folder. Always try fallbacks —
  // never treat "empty first page" as a definitive empty folder without them.
  if (options?.sharedDriveId) {
    try {
      const scoped = await listFolderChildrenWithExtra(
        folderId,
        `&corpora=drive&driveId=${encodeURIComponent(options.sharedDriveId)}`,
      );
      if (scoped.files.length > 0) {
        return scoped;
      }
    } catch {
      // keep trying
    }
  }
  try {
    const all = await listFolderChildrenWithExtra(folderId, '&corpora=allDrives');
    if (all.files.length > 0) {
      return all;
    }
  } catch {
    // keep first
  }
  return first;
}

const TREE_MAX_NODES = 80;

export type DriveFolderTreeNode = {
  id: string;
  parentId: string | null;
  name: string;
  children: DriveFile[];
};

export type DriveFolderTreeResult = {
  nodes: DriveFolderTreeNode[];
  /**
   * True when the walk hit TREE_MAX_NODES with folders still queued, or any
   * folder listing hit FOLDER_MAX_PAGES. Callers must not treat the remote
   * view as complete (no surplus local deletes).
   */
  truncated: boolean;
};

/** Root first. `maxDepth` 0 = only this folder’s children. */
export async function listDriveFolderTree(
  folderId: string,
  folderName: string,
  maxDepth: number,
  options?: { sharedDriveId?: string },
): Promise<DriveFolderTreeResult> {
  const nodes: DriveFolderTreeNode[] = [];
  const queue: { id: string; parentId: string | null; name: string; depth: number }[] = [
    { id: folderId, parentId: null, name: folderName, depth: 0 },
  ];
  const seen = new Set<string>();
  let truncated = false;
  while (queue.length > 0 && nodes.length < TREE_MAX_NODES) {
    const current = queue.shift();
    if (!current || seen.has(current.id)) {
      continue;
    }
    seen.add(current.id);
    const listed = await listFolderChildren(current.id, options);
    if (listed.truncated) {
      truncated = true;
    }
    nodes.push({
      id: current.id,
      parentId: current.parentId,
      name: current.name,
      children: listed.files,
    });
    if (current.depth >= maxDepth) {
      continue;
    }
    for (const child of listed.files.filter(isDriveFolder)) {
      queue.push({
        id: child.id,
        parentId: current.id,
        name: child.name,
        depth: current.depth + 1,
      });
    }
  }
  // Stopped because of TREE_MAX_NODES while folders remain → incomplete tree.
  if (queue.length > 0) {
    truncated = true;
  }
  return { nodes, truncated };
}

function friendlyDownloadError(error: unknown): Error {
  if (isDownloadPausedError(error) || useDownloadProgressStore.getState().pauseRequested) {
    return error instanceof DownloadPausedError ? error : new DownloadPausedError();
  }
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (raw === DOWNLOAD_TOO_SLOW || /ci ha messo troppo/i.test(raw)) {
    return new Error(DOWNLOAD_TOO_SLOW);
  }
  if (/Sessione Google scaduta|401|unauthorized/i.test(raw)) {
    return new Error('Sessione Google scaduta. Accedi di nuovo con Google.');
  }
  if (/403|insufficient|permission|non vede|canDownload|non può scaricare/i.test(raw)) {
    return new Error(
      'ReWavier non può scaricare questo brano. In Impostazioni collega di nuovo Google Drive, oppure chiedi a chi gestisce il Drive della band.',
    );
  }
  if (
    /downloadAsync|does not exist|makeDirectory|ENOENT|Directory '|missing|copy|Illegal character|HostFunction|URI\.create/i.test(
      raw,
    )
  ) {
    return new Error('Questo brano non è arrivato sul telefono. Riprova.');
  }
  if (raw.includes('/Users/') || raw.includes('Containers/')) {
    return new Error('Questo brano non è arrivato sul telefono. Riprova.');
  }
  if (raw && !raw.includes('file://') && raw.length < 180) {
    return error instanceof Error ? error : new Error(raw);
  }
  return new Error('Questo brano non è arrivato sul telefono. Riprova.');
}

function mediaDownloadError(status: number): Error {
  if (status === 401) {
    return new Error('Sessione Google scaduta. Accedi di nuovo con Google.');
  }
  if (status === 403) {
    return new Error(
      'ReWavier non può scaricare questo brano. In Impostazioni collega di nuovo Google Drive, oppure chiedi a chi gestisce il Drive della band.',
    );
  }
  if (status === 404) {
    return new Error('Questo brano non c’è più su Drive.');
  }
  return new Error('Drive non ha scaricato il brano. Riprova.');
}

/** Write binary bytes to dest — new File API first, Legacy base64 fallback (Android). */
async function writeDownloadBytes(destUri: string, bytes: Uint8Array): Promise<string> {
  const uri = toFileUri(destUri);
  try {
    const dest = new File(uri);
    if (dest.exists) {
      try {
        dest.delete();
      } catch {
        // overwrite below
      }
    }
    dest.write(bytes);
    if (dest.exists && (dest.size ?? bytes.byteLength) > 0) {
      return dest.uri;
    }
  } catch {
    // Legacy path below
  }
  // Full base64 doubles RAM — skip for large audio so one big WAV does not kill the album.
  const LARGE_BASE64_FALLBACK = 12 * 1024 * 1024;
  if (bytes.byteLength > LARGE_BASE64_FALLBACK) {
    throw new Error('Questo brano non è arrivato sul telefono. Riprova.');
  }
  const base64 = bytesToBase64(bytes);
  await LegacyFS.writeAsStringAsync(uri, base64, {
    encoding: LegacyFS.EncodingType.Base64,
  });
  const info = await LegacyFS.getInfoAsync(uri);
  if (!info.exists || (typeof info.size === 'number' && info.size <= 0)) {
    throw new Error('Questo brano non è arrivato sul telefono. Riprova.');
  }
  return uri;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode.apply(null, Array.from(slice) as number[]);
  }
  if (typeof globalThis.btoa === 'function') {
    return globalThis.btoa(binary);
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += alphabet[(triple >> 18) & 63];
    out += alphabet[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? alphabet[(triple >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? alphabet[triple & 63] : '=';
  }
  return out;
}

/** Parse Drive upload/update JSON body. Never throws SyntaxError — syncEngine can catch this. */
function parseDriveUploadBody(body: string, context: 'upload' | 'update'): DriveFile {
  const raw = typeof body === 'string' ? body.trim() : '';
  if (!raw) {
    throw new Error(`Drive ${context}: risposta vuota dopo HTTP ok.`);
  }
  try {
    const parsed = JSON.parse(raw) as DriveFile;
    if (parsed && typeof parsed === 'object' && typeof parsed.id === 'string' && parsed.id.length > 0) {
      return parsed;
    }
  } catch {
    // empty / HTML / non-JSON
  }
  throw new Error(`Drive ${context}: risposta non JSON dopo HTTP ok.`);
}

async function downloadDriveFileOnce(
  fileId: string,
  destUri: string,
  access: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  // Prefer fetch over the native resumable downloader: on Android that path
  // often fails on Drive media redirects / Shared Drive auth.
  const dest = toFileUri(destUri);
  await ensureParentDirAsync(dest);
  throwIfDownloadPaused();

  const mediaUrl = (extra = '') =>
    `${DRIVE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true${extra}`;

  const fetchMedia = async (url: string) =>
    fetchDrive(
      url,
      { headers: { Authorization: `Bearer ${access}` } },
      DOWNLOAD_HARD_MS,
    );

  let response = await fetchMedia(mediaUrl());
  if (response.status === 403) {
    response = await fetchMedia(mediaUrl('&acknowledgeAbuse=true'));
  }
  throwIfDownloadPaused();
  if (!response.ok) {
    throwDriveHttpError(response.status, 'media');
  }

  onProgress?.(0.15);
  // Full-buffer download: refuse huge files before arrayBuffer OOMs Android.
  const MAX_IN_MEMORY_DOWNLOAD = 80 * 1024 * 1024;
  const lengthHeader = response.headers.get('Content-Length');
  const declared = lengthHeader ? Number(lengthHeader) : NaN;
  if (Number.isFinite(declared) && declared > MAX_IN_MEMORY_DOWNLOAD) {
    throw new Error(
      'Questo brano è troppo grande per scaricarlo così. Prova un file più leggero, oppure chiedi a chi gestisce Drive.',
    );
  }
  const buffer = await response.arrayBuffer();
  throwIfDownloadPaused();
  if (buffer.byteLength === 0) {
    throw new Error('Drive non ha scaricato il brano. Riprova.');
  }
  if (buffer.byteLength > MAX_IN_MEMORY_DOWNLOAD) {
    throw new Error(
      'Questo brano è troppo grande per scaricarlo così. Prova un file più leggero, oppure chiedi a chi gestisce Drive.',
    );
  }
  onProgress?.(0.85);
  const written = await writeDownloadBytes(dest, new Uint8Array(buffer));
  onProgress?.(1);
  return written;
}

export async function downloadDriveFile(
  fileId: string,
  destUri: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  try {
    return await downloadDriveFileOnce(fileId, destUri, await token(), onProgress);
  } catch (error) {
    if (isDownloadPausedError(error) || useDownloadProgressStore.getState().pauseRequested) {
      throw new DownloadPausedError();
    }
    const raw = error instanceof Error ? error.message : String(error ?? '');
    const authFail =
      /Sessione Google scaduta|401|unauthorized/i.test(raw) ||
      raw.includes('Google Drive non collegato');
    if (!authFail) {
      throw friendlyDownloadError(error);
    }
    try {
      const access = await getValidGoogleAccessToken(true);
      return await downloadDriveFileOnce(fileId, destUri, access, onProgress);
    } catch (retryError) {
      if (isDownloadPausedError(retryError) || useDownloadProgressStore.getState().pauseRequested) {
        throw new DownloadPausedError();
      }
      throw friendlyDownloadError(retryError);
    }
  }
}

export async function getDriveFileParentId(fileId: string): Promise<string | undefined> {
  const data = await driveGet<{ parents?: string[] }>(
    `/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=parents`,
  );
  return data.parents?.[0];
}

export async function findChildByName(folderId: string, name: string): Promise<DriveFile | null> {
  const lower = name.trim().toLowerCase();
  const { files } = await listFolderChildren(folderId);
  return files.find((file) => file.name.toLowerCase() === lower) ?? null;
}

export async function uploadDriveFile(params: {
  name: string;
  folderId: string;
  fileUri: string;
  mimeType: string;
}): Promise<DriveFile> {
  const access = await token();
  const init = await fetch(
    `${DRIVE_UPLOAD}/files?uploadType=resumable&supportsAllDrives=true&fields=${encodeURIComponent(DRIVE_FIELDS)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${access}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': params.mimeType,
      },
      body: JSON.stringify({
        name: params.name,
        parents: [params.folderId],
        mimeType: params.mimeType,
      }),
    },
  );
  if (init.status === 401) {
    flagDriveReconnectNeeded();
    throw new Error('Sessione Google scaduta. Accedi di nuovo con Google.');
  }
  if (init.status === 403) {
    flagDriveReconnectNeeded();
    throw new Error('Ricollega Google per caricare sulla cartella Drive.');
  }
  if (!init.ok) {
    throw new Error(`Drive upload ${init.status}`);
  }
  const session = init.headers.get('Location');
  if (!session) {
    throw new Error('Drive non ha aperto la sessione di upload.');
  }
  const result = await LegacyFS.uploadAsync(session, params.fileUri, {
    httpMethod: 'PUT',
    headers: {
      Authorization: `Bearer ${access}`,
      'Content-Type': params.mimeType,
    },
    uploadType: LegacyFS.FileSystemUploadType.BINARY_CONTENT,
  });
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Drive upload ${result.status}`);
  }
  return parseDriveUploadBody(result.body, 'upload');
}

export async function updateDriveFileMedia(
  fileId: string,
  fileUri: string,
  mimeType: string,
): Promise<DriveFile> {
  const access = await token();
  const result = await LegacyFS.uploadAsync(
    `${DRIVE_UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media&supportsAllDrives=true&fields=${encodeURIComponent(DRIVE_FIELDS)}`,
    fileUri,
    {
      httpMethod: 'PATCH',
      headers: {
        Authorization: `Bearer ${access}`,
        'Content-Type': mimeType,
      },
      uploadType: LegacyFS.FileSystemUploadType.BINARY_CONTENT,
    },
  );
  if (result.status === 401) {
    flagDriveReconnectNeeded();
    throw new Error('Sessione Google scaduta. Accedi di nuovo con Google.');
  }
  if (result.status === 403) {
    flagDriveReconnectNeeded();
    throw new Error('Ricollega Google per aggiornare il file su Drive.');
  }
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Drive update ${result.status}`);
  }
  try {
    return parseDriveUploadBody(result.body, 'update');
  } catch {
    // Media update succeeded; body may still be empty/HTML. Callers already know fileId.
    return { id: fileId, name: '', mimeType };
  }
}

export async function renameDriveFile(fileId: string, name: string): Promise<DriveFile> {
  const call = async (access: string) =>
    fetch(
      `${DRIVE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(DRIVE_FIELDS)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${access}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({ name }),
      },
    );
  let response = await call(await token());
  if (response.status === 401) {
    response = await call(await getValidGoogleAccessToken(true));
  }
  if (!response.ok) {
    throwDriveHttpError(response.status);
  }
  return safeJsonParse<DriveFile>(response, 'rename');
}

export async function deleteDriveFile(fileId: string): Promise<void> {
  const access = await token();
  const response = await fetch(
    `${DRIVE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${access}` },
    },
  );
  if (response.status === 404 || response.status === 204 || response.ok) {
    return;
  }
  throw new Error(driveErrorMessage(response.status));
}
