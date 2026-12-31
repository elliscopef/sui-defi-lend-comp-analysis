import { execSync } from "node:child_process";
import buildInfo from "./build-info.json";

export function getBuildInfo(): { commit: string; built_at_utc: string | null } {
  try {
    const commit = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
    if (commit) return { commit, built_at_utc: buildInfo.built_at_utc };
  } catch {
    // Published hosts may not include git; fall back to the build marker.
  }
  return {
    commit: buildInfo.commit || "unknown",
    built_at_utc: buildInfo.built_at_utc,
  };
}
