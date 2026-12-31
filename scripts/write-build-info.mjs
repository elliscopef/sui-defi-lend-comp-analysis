import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";

function gitSha() {
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
  } catch {
    return process.env.CURSOR_COMMIT_SHA || process.env.GITHUB_SHA || "unknown";
  }
}

const info = {
  commit: gitSha(),
  built_at_utc: new Date().toISOString(),
};
writeFileSync("lib/build-info.json", `${JSON.stringify(info, null, 2)}\n`);
console.log(`build-info: ${info.commit}`);
