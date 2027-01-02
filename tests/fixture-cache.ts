import { readFileSync } from "node:fs";
import type { FetchBundle } from "../lib/fetch-bundle";

const raw = readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8");
let liveRaw: string | null = null;
let liveParsed: FetchBundle | null = null;

function liveFixture(): FetchBundle {
  liveRaw ??= readFileSync("tests/fixtures/live-2027-01-01-bundle.json", "utf8");
  liveParsed ??= JSON.parse(liveRaw) as FetchBundle;
  return liveParsed;
}

export function realShapedBundle(): FetchBundle {
  return JSON.parse(raw) as FetchBundle;
}

export function liveShapedBundle(): FetchBundle {
  return structuredClone(liveFixture());
}

export function liveShapedBundleView(): FetchBundle {
  return liveFixture();
}
