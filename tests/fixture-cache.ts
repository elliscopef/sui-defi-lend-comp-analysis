import { readFileSync } from "node:fs";
import type { FetchBundle } from "../lib/fetch-bundle";

const raw = readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8");
const liveRaw = readFileSync("tests/fixtures/live-2027-01-01-bundle.json", "utf8");
let liveParsed: FetchBundle | null = null;

export function realShapedBundle(): FetchBundle {
  return JSON.parse(raw) as FetchBundle;
}

export function liveShapedBundle(): FetchBundle {
  liveParsed ??= JSON.parse(liveRaw) as FetchBundle;
  return structuredClone(liveParsed);
}

export function liveShapedBundleView(): FetchBundle {
  liveParsed ??= JSON.parse(liveRaw) as FetchBundle;
  return liveParsed;
}
