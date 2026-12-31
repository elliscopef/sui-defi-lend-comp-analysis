import { execSync } from "node:child_process";
import buildInfo from "./build-info.json";

export function getBuildInfo(): { commit: string; built_at_utc: string | null } {
  if (buildInfo.commit && buildInfo.commit !== "unknown") {
    return { commit: buildInfo.commit, built_at_utc: buildInfo.built_at_utc };
  }
  try {
    return {
      commit: execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(),
      built_at_utc: buildInfo.built_at_utc,
    };
  } catch {
    return { commit: "unknown", built_at_utc: buildInfo.built_at_utc };
  }
}
