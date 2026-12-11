import { Platform, Share } from 'react-native';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { isDownloaded, playableUri } from '../domain/audioFormats';
import type { Track } from '../domain/models';
import { toFileUri } from './fsSafe';

const SHARE_ERROR = 'Non riesco ad aprire il menu di condivisione.';

function isUserCancel(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? '');
  return /cancel|dismiss|abort/i.test(text);
}

function safeFileName(name: string): string {
  return (
    name
      .replace(/\[/g, '(')
      .replace(/\]/g, ')')
      .replace(/[/\\?%*:|"<>#{}]/g, '-')
      .trim() || 'audio'
  );
}

function exportFileName(track: Track): string {
  const source = track.sourceFileName?.trim();
  if (source) {
    return safeFileName(source);
  }
  const extMatch = track.fileUri?.match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1]! : 'mp3';
  return `${safeFileName(track.title)}.${ext}`;
}

function mimeForName(name: string): string {
  const lower = name.toLowerCase();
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
  return 'audio/*';
}

function utiForName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.wav')) {
    return 'public.wav';
  }
  if (lower.endsWith('.mp3')) {
    return 'public.mp3';
  }
  if (lower.endsWith('.m4a') || lower.endsWith('.aac')) {
    return 'public.mpeg-4-audio';
  }
  return 'public.audio';
}

async function cacheForShare(sourceUri: string, fileName: string): Promise<string> {
  const source = new File(toFileUri(sourceUri));
  if (!source.exists) {
    throw new Error('Non trovo il file audio su questo dispositivo.');
  }
  const dest = new File(Paths.cache, fileName);
  if (dest.exists) {
    dest.delete();
  }
  source.copy(dest);
  if (!dest.exists) {
    throw new Error('Non trovo il file audio su questo dispositivo.');
  }
  return dest.uri;
}

async function presentShare(
  fileUri: string,
  dialogTitle: string,
  mimeType: string,
  uti: string,
): Promise<void> {
  if (Platform.OS === 'ios') {
    try {
      await Share.share({ url: fileUri, title: dialogTitle });
      return;
    } catch (error) {
      if (isUserCancel(error)) {
        return;
      }
    }
  }
  const available = await Sharing.isAvailableAsync();
  if (!available) {
    throw new Error(SHARE_ERROR);
  }
  await Sharing.shareAsync(fileUri, {
    mimeType,
    UTI: uti,
    dialogTitle,
  });
}

export async function shareTrackAudio(track: Track): Promise<void> {
  if (!isDownloaded(track)) {
    throw new Error('Scarica il brano sul telefono prima di condividerlo.');
  }
  const sourceUri = playableUri(track);
  if (!sourceUri || sourceUri.startsWith('http')) {
    throw new Error('Non trovo il file audio su questo dispositivo.');
  }
  const fileName = exportFileName(track);
  const cachedUri = await cacheForShare(sourceUri, fileName);
  const dialogTitle = track.title.trim() || 'Brano';
  try {
    await presentShare(cachedUri, dialogTitle, mimeForName(fileName), utiForName(fileName));
  } catch (error) {
    if (isUserCancel(error)) {
      return;
    }
    throw error;
  }
}