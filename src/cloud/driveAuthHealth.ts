import { useSessionStore } from '../store/sessionStore';
import { useSyncStore } from '../store/syncStore';

const DRIVE_RECONNECT_HINT =
  'Vai in Impostazioni, tocca Google Drive e spunta tutte le caselle. Poi riprova.';

let lastFlagAt = 0;

export function driveReconnectHint(): string {
  return DRIVE_RECONNECT_HINT;
}

export function isDriveReconnectError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message;
  return (
    message.includes('Ricollega Google') ||
    message.includes('Sessione Google scaduta') ||
    message.includes('non vede le cartelle') ||
    message.includes('non può scaricare') ||
    message.includes('permesso Drive') ||
    message.includes('Manca l’accesso ai Drive della band') ||
    message.includes('spunta tutte le caselle')
  );
}

/** Session says Collegato but API refused — unblock Settings + banner. */
export function flagDriveReconnectNeeded(message = DRIVE_RECONNECT_HINT): void {
  const now = Date.now();
  if (now - lastFlagAt < 4_000) {
    return;
  }
  lastFlagAt = now;
  useSessionStore.getState().markDriveUnlinked();
  const sync = useSyncStore.getState();
  sync.finish({
    lastSyncedAt: now,
    needsFileRefresh: true,
    message,
  });
}