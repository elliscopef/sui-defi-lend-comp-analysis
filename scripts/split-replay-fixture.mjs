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
  if (current.manifestHash === manifestHash) process.exit(0);
  rmSync(out, { recursive: true, force: true });
}

const manifest = JSON.parse(manifestText.toString("utf8"));
mkdirSync(out, { recursive: true });
const records = manifest.records.map((row, index) => {
  const file = `${String(index).padStart(3, "0")}-${createHash("sha1").update(`${row.method}\n${row.url}\n${row.body ?? ""}`).digest("hex").slice(0, 12)}.json`;
  writeFileSync(join(out, file), JSON.stringify(row.response));
  return { method: row.method, url: row.url, body: row.body ?? null, status: row.status, file };
});
writeFileSync(indexPath, JSON.stringify({ manifestHash, records }));
