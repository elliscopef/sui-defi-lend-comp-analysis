import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function getBuildInfo(): { commit: string; built_at_utc: string | null } {
  try {
    const parsed = JSON.parse(readFileSync("lib/build-info.json", "utf8")) as {
      commit?: string;
      built_at_utc?: string | null;
    };
    if (parsed.commit && parsed.commit !== "unknown") {
      return { commit: parsed.commit, built_at_utc: parsed.built_at_utc ?? null };
    }
  } catch {
    // Build marker is generated during `npm run build`.
  }
  try {
    return {
      commit: execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(),
      built_at_utc: null,
    };
  } catch {
    return { commit: "unknown", built_at_utc: null };
  }
}
