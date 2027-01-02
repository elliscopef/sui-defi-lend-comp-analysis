import { readFileSync } from "node:fs";
import type { FetchBundle } from "../lib/fetch-bundle";

const raw = readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8");
let realParsed: FetchBundle | null = null;
let liveRaw: string | null = null;
let liveParsed: FetchBundle | null = null;

function liveFixture(): FetchBundle {
  liveRaw ??= readFileSync("tests/fixtures/live-2027-01-01-bundle.json", "utf8");
  liveParsed ??= JSON.parse(liveRaw) as FetchBundle;
  return liveParsed;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export function realShapedBundle(): FetchBundle {
  realParsed ??= deepFreeze(JSON.parse(raw) as FetchBundle);
  return structuredClone(realParsed);
}

export function liveShapedBundle(): FetchBundle {
  return structuredClone(liveFixture());
}

export function liveShapedBundleView(): FetchBundle {
  return liveFixture();
}
