export function deployedHost(): boolean {
  const nodeEnv = (process.env.NODE_ENV ?? "").trim().toLowerCase();
  return (
    nodeEnv === "production" ||
    Boolean(process.env.CURSOR_APP_ID?.trim()) ||
    Boolean(process.env.VERCEL?.trim()) ||
    Boolean(process.env.VERCEL_ENV?.trim())
  );
}

export function productionTestFlag(): string | null {
  if (!deployedHost()) return null;
  if ((process.env.VITEST ?? "").trim()) return "VITEST";
  if ((process.env.NODE_ENV ?? "").trim().toLowerCase() === "test") return "NODE_ENV=test";
  if ((process.env.HTTP_REPLAY_DIR ?? "").trim()) return "HTTP_REPLAY_DIR";
  return null;
}

/** Production and hosted environments refuse replay and test flags. */
export function assertNoReplayInProduction(): void {
  const flag = productionTestFlag();
  if (!flag) return;
  const message = `Refusing to start: ${flag} is set in production or on the deployed host`;
  console.error(message);
  throw new Error(message);
}
