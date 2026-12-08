import { File } from 'expo-file-system';
import * as LegacyFS from 'expo-file-system/legacy';

import { isDownloaded, isRemoteHttpUri } from '../domain/audioFormats';
import type { Track } from '../domain/models';
import { isPeaksCacheName } from '../domain/sidecar';
import {
  fileExtension,
  isUniqueAudioFileNameVariant,
  safeDisplayFileName,
  safeTempFileName,
} from './fileNames';
import { audioRelativePrefix } from './libraryOwner';
import { audioDirectory, downloadsDirectory, ensureAudioDirectory, inboxDirectory } from './libraryPaths';
import { toFileUri } from './fsSafe';
import {
  libraryFileExists,
  persistLibraryUri,
  recoverAudioRelative,
  resolveLibraryUri,
  resolvedPlayableUri,
} from './libraryUris';

export { audioDirectory, downloadsDirectory, ensureInboxDirectory, inboxDirectory } from './libraryPaths';

export type CopyToDownloadsOptions = {
  /** Replace the requested name in place — never create "name 2.ext" siblings. */
  overwrite?: boolean;
};

function audioNameTaken(dir: ReturnType<typeof audioDirectory>, name: string): boolean {
  try {
    return new File(dir, name).exists === true;
  } catch {
    // Android URI.create can throw on odd names — treat as taken and pick another.
    return true;
  }
}

export function uniqueAudioFileName(fileName: string): string {
  const safe = safeDisplayFileName(fileName);
  const dir = audioDirectory();
  if (!audioNameTaken(dir, safe)) {
    return safe;
  }
  const dot = safe.lastIndexOf('.');
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base} ${n}${ext}`;
    if (!audioNameTaken(dir, candidate)) {
      return candidate;
    }
  }
  // Last resort: ASCII-only temp name (always constructible on Android).
  return safeTempFileName('audio', `${Date.now()}`, fileName);
}

export function fileExists(uri?: string): boolean {
  return libraryFileExists(uri);
}

function basenameFromUri(uri: string): string {
  const clean = uri.split('?')[0] ?? uri;
  return decodeURIComponent(clean.replace(/\/$/, '').split('/').pop() ?? '');
}

function audioBasenameStem(fileName: string): string {
  const ext = fileExtension(fileName);
  return ext ? fileName.slice(0, -ext.length) : fileName;
}

/** Map "Song 2.mauro.rewavier.json" → "Song 2" (drop .rewavier.json and optional author slug). */
export function audioStemFromSidecarName(name: string): string | null {
  const lower = name.toLowerCase();
  if (!lower.endsWith('.rewavier.json')) {
    return null;
  }
  const withoutSuffix = name.slice(0, -'.rewavier.json'.length);
  const parts = withoutSuffix.split('.');
  const maybeSlug = parts.length >= 2 ? parts[parts.length - 1]! : '';
  if (parts.length >= 2 && /^[a-z0-9_-]+$/i.test(maybeSlug)) {
    return parts.slice(0, -1).join('.');
  }
  return withoutSuffix;
}

/** Drop leftover "Song 2.mp3" / peaks / "Song 2.*.rewavier.json" after overwriting Song.mp3. */
export async function removeNumberedAudioVariants(
  wantedFileName: string,
  keepName: string,
): Promise<void> {
  const dir = audioDirectory();
  if (!dir.exists) {
    return;
  }
  let entries: { uri: string }[] = [];
  try {
    entries = dir.list();
  } catch {
    return;
  }
  const keep = safeDisplayFileName(keepName);
  const wanted = safeDisplayFileName(wantedFileName);
  const wantedExt = fileExtension(wanted) || '.mp3';
  const keepStem = audioBasenameStem(keep);
  for (const entry of entries) {
    const name = safeDisplayFileName(basenameFromUri(entry.uri));
    if (!name || name === keep) {
      continue;
    }
    let shouldRemove = false;
    if (isPeaksCacheName(name)) {
      shouldRemove = isUniqueAudioFileNameVariant(
        `${name.slice(0, -'.peaks.json'.length)}${wantedExt}`,
        wanted,
      );
    } else if (name.toLowerCase().endsWith('.rewavier.json')) {
      const audioStem = audioStemFromSidecarName(name);
      if (!audioStem || audioStem === keepStem) {
        continue;
      }
      shouldRemove = isUniqueAudioFileNameVariant(`${audioStem}${wantedExt}`, wanted);
    } else {
      shouldRemove = isUniqueAudioFileNameVariant(name, wanted);
    }
    if (!shouldRemove) {
      continue;
    }
    try {
      await LegacyFS.deleteAsync(entry.uri, { idempotent: true });
    } catch {
      // best-effort cleanup
    }
  }
}

export async function copyToInbox(sourceUri: string, _trackId: string, fileName: string): Promise<string> {
  return copyToDownloads(sourceUri, _trackId, fileName);
}

export async function copyToDownloads(
  sourceUri: string,
  _trackId: string,
  fileName: string,
  options?: CopyToDownloadsOptions,
): Promise<string> {
  await ensureAudioDirectory();
  const overwrite = options?.overwrite === true;
  let name = overwrite ? safeDisplayFileName(fileName) : uniqueAudioFileName(fileName);
  let dest: File;
  try {
    dest = new File(audioDirectory(), name);
  } catch {
    name = overwrite
      ? safeTempFileName('audio', _trackId || `${Date.now()}`, fileName)
      : safeTempFileName('audio', _trackId || `${Date.now()}`, fileName);
    dest = new File(audioDirectory(), name);
  }
  const from = resolveLibraryUri(sourceUri) ?? sourceUri;
  if (from === dest.uri) {
    return persistLibraryUri(dest.uri) ?? `${audioRelativePrefix()}/${name}`;
  }
  const fromUri = toFileUri(from);
  const destUri = toFileUri(dest.uri);
  try {
    const source = new File(fromUri);
    if (source.exists) {
      if (dest.exists) {
        dest.delete();
      }
      source.copy(dest);
      if (dest.exists) {
        if (overwrite) {
          void removeNumberedAudioVariants(fileName, name);
        }
        return persistLibraryUri(dest.uri) ?? `${audioRelativePrefix()}/${name}`;
      }
    }
  } catch {
    // Legacy copy below — Android sometimes writes with LegacyFS and new File.copy fails.
  }
  try {
    const info = await LegacyFS.getInfoAsync(fromUri);
    if (!info.exists) {
      throw new Error('missing');
    }
    const existing = await LegacyFS.getInfoAsync(destUri);
    if (existing.exists) {
      await LegacyFS.deleteAsync(destUri, { idempotent: true });
    }
    await LegacyFS.copyAsync({ from: fromUri, to: destUri });
    const copied = await LegacyFS.getInfoAsync(destUri);
    if (!copied.exists) {
      throw new Error('missing');
    }
  } catch {
    throw new Error('Questo brano non è arrivato sul telefono. Riprova.');
  }
  if (overwrite) {
    void removeNumberedAudioVariants(fileName, name);
  }
  return persistLibraryUri(dest.uri) ?? `${audioRelativePrefix()}/${name}`;
}

export async function removeUri(uri?: string): Promise<void> {
  const resolved = resolveLibraryUri(uri);
  if (!resolved || !fileExists(uri)) {
    return;
  }
  try {
    await LegacyFS.deleteAsync(resolved, { idempotent: true });
  } catch {
    // already gone
  }
}

function keepLocalUri(uri?: string): string | undefined {
  if (!uri || isRemoteHttpUri(uri)) {
    return undefined;
  }
  const persisted = persistLibraryUri(uri);
  return persisted && !isRemoteHttpUri(persisted) && fileExists(persisted) ? persisted : undefined;
}

export function reconcileTrack(track: Track): Track {
  const recovered = recoverAudioRelative({
    ...track,
    fileUri: isRemoteHttpUri(track.fileUri) ? undefined : track.fileUri,
    inboxUri: isRemoteHttpUri(track.inboxUri) ? undefined : track.inboxUri,
  });
  const fileUri = keepLocalUri(recovered.fileUri) ?? keepLocalUri(track.fileUri);
  const inboxUri = keepLocalUri(recovered.inboxUri) ?? keepLocalUri(track.inboxUri);
  const onDevice = Boolean(fileUri || inboxUri);
  const artworkUri = persistLibraryUri(track.artworkUri);
  const remoteUri = track.remoteUri?.startsWith('http') ? track.remoteUri : undefined;
  return {
    ...track,
    fileUri,
    inboxUri,
    remoteUri,
    downloaded: onDevice,
    downloadedAt: onDevice ? track.downloadedAt : undefined,
    artworkUri: artworkUri && fileExists(artworkUri) ? artworkUri : undefined,
  };
}

export function trackNeedsDownload(track: Track): boolean {
  return !isDownloaded(track) && Boolean(resolvedPlayableUri(track) || track.remoteUri);
}
