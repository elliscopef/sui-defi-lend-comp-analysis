import { readFileSync } from "node:fs";
import type { FetchBundle } from "../lib/fetch-bundle";

const raw = readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8");

export function realShapedBundle(): FetchBundle {
  return JSON.parse(raw) as FetchBundle;
}
