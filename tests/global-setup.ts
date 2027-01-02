import { execFileSync } from "node:child_process";
import { cpSync, existsSync } from "node:fs";

export default function setup() {
  execFileSync("node", ["scripts/split-replay-fixture.mjs"], { cwd: process.cwd(), stdio: "inherit" });
  execFileSync("npm", ["run", "build"], { cwd: process.cwd(), stdio: "inherit", timeout: 180_000 });
  if (!existsSync(".next/standalone/server.js")) {
    throw new Error("standalone server was not built");
  }
  cpSync(".next/static", ".next/standalone/.next/static", { recursive: true });
  if (existsSync("public")) cpSync("public", ".next/standalone/public", { recursive: true });
}
