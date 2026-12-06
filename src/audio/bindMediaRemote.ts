import {
  addMediaRemoteListener,
  setMediaRemoteEnabled,
} from '../../modules/media-remote';
import { usePlayerStore } from '../store/playerStore';
import {
  dispatchRemoteCommand,
  setRemoteCommandHandler,
  type RemoteMediaCommand,
} from './remoteCommandBridge';

/**
 * Wire Control Center / lock screen / car Bluetooth next·previous·stop
 * into the same actions as the in-app cassette keys.
 */
export function bindMediaRemoteControls(): () => void {
  setRemoteCommandHandler(handleRemoteCommand);
  setMediaRemoteEnabled(true);
  const sub = addMediaRemoteListener((command) => {
    dispatchRemoteCommand(command);
  });
  return () => {
    sub.remove();
    setMediaRemoteEnabled(false);
    setRemoteCommandHandler(null);
  };
}

function handleRemoteCommand(command: RemoteMediaCommand): void {
  const store = usePlayerStore.getState();
  if (!store.track.id) {
    return;
  }

  switch (command) {
    case 'stop':
      store.stop();
      return;
    case 'next':
      store.skipBy(1, { autoPlay: true, wrap: store.repeatAlbum });
      return;
    case 'previous':
      // Car / headset habit: restart the current track if we are past the intro.
      if (store.positionMs > 3000) {
        store.stop();
        store.play();
        return;
      }
      store.skipBy(-1, { autoPlay: true, wrap: store.repeatAlbum });
      return;
  }
}
