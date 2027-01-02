export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertNoReplayInProduction } = await import("./lib/replay-guard");
    assertNoReplayInProduction();
    // The first dashboard refresh starts the scan after its own upstream reads finish.
  }
}
