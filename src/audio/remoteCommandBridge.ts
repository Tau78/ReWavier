export type RemoteMediaCommand = 'stop' | 'next' | 'previous';

type Handler = (command: RemoteMediaCommand) => void;

let handler: Handler | null = null;

/** Avoid importing playerStore from fileEngine (circular). */
export function setRemoteCommandHandler(next: Handler | null): void {
  handler = next;
}

export function dispatchRemoteCommand(command: RemoteMediaCommand): void {
  handler?.(command);
}
