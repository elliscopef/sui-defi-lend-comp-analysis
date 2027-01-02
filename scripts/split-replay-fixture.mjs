import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const dir = "tests/fixtures/http-2027-01-01";
const out = join(dir, "split");
const indexPath = join(out, "index.json");
if (existsSync(indexPath)) process.exit(0);

const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
mkdirSync(out, { recursive: true });
const records = manifest.records.map((row, index) => {
  const file = `${String(index).padStart(3, "0")}-${createHash("sha1").update(`${row.method}\n${row.url}\n${row.body ?? ""}`).digest("hex").slice(0, 12)}.json`;
  writeFileSync(join(out, file), JSON.stringify(row.response));
  return { method: row.method, url: row.url, body: row.body ?? null, status: row.status, file };
});
writeFileSync(indexPath, JSON.stringify({ records }));
