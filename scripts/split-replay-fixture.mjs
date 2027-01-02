import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const dir = "tests/fixtures/http-2027-01-01";
const out = join(dir, "split");
const indexPath = join(out, "index.json");
const manifestText = readFileSync(join(dir, "manifest.json"));
const manifestHash = createHash("sha256").update(manifestText).digest("hex");
if (existsSync(indexPath)) {
  const current = JSON.parse(readFileSync(indexPath, "utf8"));
  if (current.manifestHash === manifestHash && current.slimVersion === 1) process.exit(0);
  rmSync(out, { recursive: true, force: true });
}

function slimProtocol(response) {
  if (!response || typeof response !== "object") return response;
  const next = { ...response };
  delete next.tokens;
  delete next.tokensInUsd;
  if (Array.isArray(next.tvl) && next.tvl.length > 120) next.tvl = next.tvl.slice(-120);
  if (next.chainTvls && typeof next.chainTvls === "object") {
    const kept = {};
    for (const [key, value] of Object.entries(next.chainTvls)) {
      if (key !== "Sui" && !key.startsWith("Sui-")) continue;
      if (value && typeof value === "object") {
        const entry = { ...value };
        delete entry.tokens;
        delete entry.tokensInUsd;
        if (Array.isArray(entry.tvl) && entry.tvl.length > 120) entry.tvl = entry.tvl.slice(-120);
        kept[key] = entry;
      } else kept[key] = value;
    }
    next.chainTvls = kept;
  }
  return next;
}

function slim(url, response) {
  if (url.includes("yields.llama.fi/pools") && response && Array.isArray(response.data)) {
    const kept = [];
    let filteredCount = 0;
    for (const row of response.data) {
      if (row && row.chain === "Sui") kept.push(row);
      else filteredCount += 1;
    }
    return { ...response, data: kept, filteredCount };
  }
  if (url.includes("/protocol/")) return slimProtocol(response);
  return response;
}

const manifest = JSON.parse(manifestText.toString("utf8"));
mkdirSync(out, { recursive: true });
const records = manifest.records.map((row, index) => {
  const file = `${String(index).padStart(3, "0")}-${createHash("sha1").update(`${row.method}\n${row.url}\n${row.body ?? ""}`).digest("hex").slice(0, 12)}.json`;
  writeFileSync(join(out, file), JSON.stringify(slim(row.url, row.response)));
  return { method: row.method, url: row.url, body: row.body ?? null, status: row.status, file };
});
writeFileSync(indexPath, JSON.stringify({ manifestHash, slimVersion: 1, records }));
