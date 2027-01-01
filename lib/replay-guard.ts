const REPLAY_FLAGS = ["HTTP_REPLAY_DIR", "VITEST"] as const;

export function replayFlagSet(): string | null {
  for (const flag of REPLAY_FLAGS) {
    if (process.env[flag]?.trim()) return flag;
  }
  return null;
}

export function deployedHost(): boolean {
  return process.env.NODE_ENV === "production" || Boolean(process.env.CURSOR_APP_ID?.trim());
}

/** Production and the deployed host refuse replay and test flags. */
export function assertNoReplayInProduction(): void {
  const flag = replayFlagSet();
  if (!flag || !deployedHost()) return;
  // Vitest sets VITEST itself. A replay directory in production is still refused.
  if (flag === "VITEST" && process.env.NODE_ENV !== "production" && !process.env.CURSOR_APP_ID?.trim()) return;
  if (flag === "VITEST" && process.env.NODE_ENV === "production" && process.env.VITEST === "true" && !process.env.HTTP_REPLAY_DIR?.trim()) {
    return;
  }
  const message = `Refusing to start: ${flag} is set in production or on the deployed host`;
  console.error(message);
  throw new Error(message);
}
