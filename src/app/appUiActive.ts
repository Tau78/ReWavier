import { AppState, type AppStateStatus } from 'react-native';

/** Foreground UI: lock screen / Control Center still play audio, but we pause decorative work. */
export function isAppUiActive(state: AppStateStatus = AppState.currentState): boolean {
  return state === 'active';
}

export function onAppUiActiveChange(listener: (active: boolean) => void): () => void {
  const handler = (next: AppStateStatus) => {
    listener(isAppUiActive(next));
  };
  const sub = AppState.addEventListener('change', handler);
  return () => sub.remove();
}