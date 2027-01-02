import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FetchBundle } from "../lib/fetch-bundle";
import type { FetchResult } from "../lib/http";

const raw = readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8");
let liveRaw: string | null = null;
let liveParsed: FetchBundle | null = null;

function liveFixture(): FetchBundle {
  liveRaw ??= readFileSync("tests/fixtures/live-2027-01-01-bundle.json", "utf8");
  liveParsed ??= JSON.parse(liveRaw) as FetchBundle;
  return liveParsed;
}

const fixtureHashes = new Map<string, string>();

function rememberFixtureHashes(bundle: FetchBundle): void {
  const remember = (key: string, result: FetchResult<unknown> | undefined) => {
    if (!result?.ok) return;
    fixtureHashes.set(key, createHash("sha256").update(JSON.stringify(result.data)).digest("hex"));
  };
  for (const [key, value] of Object.entries(bundle)) {
    if (key === "protocols") continue;
    remember(key, value as FetchResult<unknown>);
  }
  for (const [slug, result] of Object.entries(bundle.protocols)) remember(`protocol:${slug}`, result as FetchResult<unknown>);
}

rememberFixtureHashes(JSON.parse(raw) as FetchBundle);

function stampInputHashes(bundle: FetchBundle): FetchBundle {
  const stamp = (key: string, result: FetchResult<unknown> | undefined) => {
    if (!result?.ok) return;
    const hash = fixtureHashes.get(key);
    if (hash) result.inputHash = hash;
  };
  for (const [key, value] of Object.entries(bundle)) {
    if (key === "protocols") continue;
    stamp(key, value as FetchResult<unknown>);
  }
  for (const [slug, result] of Object.entries(bundle.protocols)) stamp(`protocol:${slug}`, result as FetchResult<unknown>);
  return bundle;
}

export function realShapedBundle(): FetchBundle {
  return stampInputHashes(JSON.parse(raw) as FetchBundle);
}

export function liveShapedBundle(): FetchBundle {
  return structuredClone(liveFixture());
}

export function liveShapedBundleView(): FetchBundle {
  return liveFixture();
}
