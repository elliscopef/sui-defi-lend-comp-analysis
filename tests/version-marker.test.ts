import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getBuildInfo } from "../lib/version";

describe("build marker", () => {
  it("reads the build-time marker and does not shell out to git", () => {
    const source = readFileSync("lib/version.ts", "utf8");
    expect(source).not.toContain("git rev-parse");
    const info = getBuildInfo();
    const marker = JSON.parse(readFileSync("lib/build-info.json", "utf8")) as { commit: string };
    expect(info.commit).toBe(marker.commit);
    expect(info.commit).not.toBe("unknown");
  });
});
