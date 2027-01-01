export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertNoReplayInProduction } = await import("./lib/replay-guard");
    assertNoReplayInProduction();
    const { ensureUserIndexStarted } = await import("./lib/user-index/store");
    ensureUserIndexStarted();
  }
}
