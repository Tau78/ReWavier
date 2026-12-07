import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export type RemoteMediaCommand = 'stop' | 'next' | 'previous';

type MediaRemoteNative = {
  setEnabled: (enabled: boolean) => void;
  addListener: (
    eventName: 'onRemoteCommand',
    listener: (event: { command: string }) => void,
  ) => EventSubscription;
};

const native = requireOptionalNativeModule<MediaRemoteNative>('MediaRemote');

/** Enable lock-screen / Bluetooth next, previous, stop (iOS). No-op in Expo Go. */
export function setMediaRemoteEnabled(enabled: boolean): void {
  try {
    native?.setEnabled(enabled);
  } catch {
    // Expo Go or binary without the native module
  }
}

export function addMediaRemoteListener(
  listener: (command: RemoteMediaCommand) => void,
): EventSubscription | { remove: () => void } {
  if (!native?.addListener) {
    return { remove: () => undefined };
  }
  try {
    return native.addListener('onRemoteCommand', (event) => {
      const command = event?.command;
      if (command === 'stop' || command === 'next' || command === 'previous') {
        listener(command);
      }
    });
  } catch {
    return { remove: () => undefined };
  }
}
