import buildInfo from "./build-info.json";

export function getBuildInfo(): { commit: string; built_at_utc: string | null } {
  return {
    commit: buildInfo.commit || "unknown",
    built_at_utc: buildInfo.built_at_utc ?? null,
  };
}
