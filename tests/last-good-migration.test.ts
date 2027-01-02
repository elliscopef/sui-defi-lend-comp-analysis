import { spawn } from "node:child_process";
import { expect, it } from "vitest";

async function runScript(script: string): Promise<Record<string, unknown>> {
  const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: process.cwd() });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as Record<string, unknown>;
}

it("expands a dbeea89 jsonb store and lets dbeea89 read and write after the migration", async () => {
  const body = await runScript(`
    import { readFile } from "node:fs/promises";
    import { PGlite } from "@electric-sql/pglite";
    const db = new PGlite();
    const apply = async (file) => db.exec(await readFile(file, "utf8"));
    await apply("migrations/001_source_last_good.sql");
    const payload = { rows: [{ pool: "SUI", tvl: 12.5 }], note: "kept" };
    await db.query(
      "insert into source_last_good (source_key, payload, fetched_at, updated_at) values ($1, $2::jsonb, $3::timestamptz, now())",
      ["poolRows", JSON.stringify(payload), "2027-01-01T00:00:00.000Z"],
    );
    for (const file of [
      "migrations/002_content_fingerprint.sql",
      "migrations/003_source_freshness.sql",
      "migrations/004_freshness_fingerprint.sql",
      "migrations/005_payload_text.sql",
      "migrations/006_expand_payload_text.sql",
      "migrations/006_expand_payload_text.sql",
    ]) await apply(file);
    const migrated = await db.query(
      "select payload, payload_text, pg_typeof(payload)::text as data_type from source_last_good where source_key = 'poolRows'",
    );
    await db.query(
      "insert into source_last_good (source_key, payload, payload_text, fetched_at, updated_at) values ($1, $2::jsonb, $2, $3::timestamptz, now()) on conflict (source_key) do update set payload = excluded.payload, payload_text = excluded.payload_text, fetched_at = excluded.fetched_at",
      ["stablecoins", JSON.stringify([{ date: 2 }]), "2027-01-01T00:00:01.000Z"],
    );
    const legacyRead = await db.query("select payload, fetched_at from source_last_good where source_key = 'stablecoins'");
    await db.query(
      "insert into source_last_good (source_key, payload, fetched_at, updated_at) values ($1, $2::jsonb, $3::timestamptz, now()) on conflict (source_key) do update set payload = excluded.payload, fetched_at = excluded.fetched_at, updated_at = now()",
      ["stablecoins", JSON.stringify([{ date: 3 }]), "2027-01-01T00:00:02.000Z"],
    );
    const afterLegacyWrite = await db.query("select payload from source_last_good where source_key = 'stablecoins'");
    console.log(JSON.stringify({
      dataType: migrated.rows[0].data_type,
      kept: migrated.rows[0].payload,
      textKept: JSON.parse(migrated.rows[0].payload_text),
      legacyDate: legacyRead.rows[0].payload[0].date,
      legacyWriteDate: afterLegacyWrite.rows[0].payload[0].date,
    }));
    await db.close();
  `);
  expect(body.dataType).toBe("jsonb");
  expect(body.kept).toEqual({ rows: [{ pool: "SUI", tvl: 12.5 }], note: "kept" });
  expect(body.textKept).toEqual({ rows: [{ pool: "SUI", tvl: 12.5 }], note: "kept" });
  expect(body.legacyDate).toBe(2);
  expect(body.legacyWriteDate).toBe(3);
});
