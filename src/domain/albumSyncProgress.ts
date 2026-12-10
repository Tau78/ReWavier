import type { AlbumSyncPhase } from '../store/downloadProgressStore';

/** User-visible label for album Drive sync phases (copy non tecnica). */
export function albumSyncProgressLabel(
  phase: AlbumSyncPhase,
  done: number,
  total: number,
): string {
  const max = Math.max(total, 1);
  if (phase === 'listing') {
    return `Controllo Drive… ${Math.min(done, max)}/${max}`;
  }
  if (phase === 'order') {
    return 'Allineo l’ordine…';
  }
  return `Scarico i brani… ${Math.min(done, max)}/${max}`;
}