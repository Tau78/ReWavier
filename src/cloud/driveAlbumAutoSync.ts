import { AppState } from 'react-native';

import { useLibraryStore } from '../store/libraryStore';
import { useSessionStore } from '../store/sessionStore';
import { shouldSkipCloudSync } from '../auth/demoAccount';

import { hasDriveToken } from './driveApi';
import { peekDriveAlbum } from './syncEngine';

const RESUME_DEBOUNCE_MS = 4_000;
const ACTIVE_INTERVAL_MS = 10 * 60 * 1000;

let installed = false;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;
let intervalTimer: ReturnType<typeof setInterval> | null = null;
let peekChain: Promise<void> = Promise.resolve();

function driveAlbumsToPeek() {
  const library = useLibraryStore.getState();
  const removedAlbums = new Set(library.removedAlbumIds);
  const removedFolders = new Set(library.removedDriveFolderIds);
  return library.albums.filter((album) => {
    if (album.origin !== 'drive' || !album.driveFolderId?.trim()) {
      return false;
    }
    if (removedAlbums.has(album.id)) {
      return false;
    }
    if (removedFolders.has(album.driveFolderId)) {
      return false;
    }
    return true;
  });
}

async function peekAllDriveAlbums(): Promise<void> {
  const user = useSessionStore.getState().user;
  if (!user?.onboarded || shouldSkipCloudSync(user)) {
    return;
  }
  if (!(await hasDriveToken())) {
    return;
  }
  for (const album of driveAlbumsToPeek()) {
    if (AppState.currentState !== 'active') {
      return;
    }
    try {
      await peekDriveAlbum(album.id, { autoImportNews: true });
    } catch {
      // Un album non deve bloccare gli altri.
    }
  }
}

function enqueuePeekAll(): void {
  peekChain = peekChain.then(() => peekAllDriveAlbums()).catch(() => undefined);
}

function scheduleResumePeek(): void {
  if (resumeTimer) {
    clearTimeout(resumeTimer);
  }
  resumeTimer = setTimeout(() => {
    resumeTimer = null;
    if (AppState.currentState === 'active') {
      enqueuePeekAll();
    }
  }, RESUME_DEBOUNCE_MS);
}

function startInterval(): void {
  if (intervalTimer) {
    return;
  }
  intervalTimer = setInterval(() => {
    if (AppState.currentState === 'active') {
      enqueuePeekAll();
    }
  }, ACTIVE_INTERVAL_MS);
}

function stopInterval(): void {
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
}

/** Lightweight Drive peek on resume + every 10 min while the app is open. */
export function installDriveAlbumAutoSync(): () => void {
  if (installed) {
    return () => undefined;
  }
  installed = true;

  const sub = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      scheduleResumePeek();
      startInterval();
      return;
    }
    if (resumeTimer) {
      clearTimeout(resumeTimer);
      resumeTimer = null;
    }
    if (state === 'background') {
      stopInterval();
    }
  });

  if (AppState.currentState === 'active') {
    scheduleResumePeek();
    startInterval();
  }

  return () => {
    sub.remove();
    stopInterval();
    if (resumeTimer) {
      clearTimeout(resumeTimer);
      resumeTimer = null;
    }
    installed = false;
  };
}