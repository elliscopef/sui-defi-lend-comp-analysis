export type SourceMode = "live" | "replay";

let activeMode: SourceMode | null = null;
const listeners = new Set<() => void>();

export function currentSourceMode(): SourceMode {
  return process.env.HTTP_REPLAY_DIR?.trim() ? "replay" : "live";
}

export function onSourceModeChange(listener: () => void): void {
  listeners.add(listener);
}

/** Drop replay-origin memory when the process switches between replay and live. */
export function syncSourceMode(): SourceMode {
  const mode = currentSourceMode();
  if (activeMode !== null && activeMode !== mode) {
    for (const listener of listeners) listener();
  }
  activeMode = mode;
  return mode;
}
