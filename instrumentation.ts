export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ensureUserIndexStarted } = await import("./lib/user-index/store");
    ensureUserIndexStarted();
  }
}
