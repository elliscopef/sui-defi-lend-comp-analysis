import { spawn } from "node:child_process";
import { expect, it } from "vitest";

it("migrates a dbeea89 jsonb store to text and rolls it back without data loss", async () => {
  const script = `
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
      "migrations/005_payload_text.sql",
    ]) await apply(file);
    const migrated = await db.query(
      "select p.payload, c.data_type from source_last_good p join information_schema.columns c on c.table_name = 'source_last_good' and c.column_name = 'payload' where p.source_key = 'poolRows'",
    );
    await apply("migrations/rollback/payload_jsonb.sql");
    await apply("migrations/rollback/payload_jsonb.sql");
    const rolled = await db.query(
      "select p.payload, c.data_type from source_last_good p join information_schema.columns c on c.table_name = 'source_last_good' and c.column_name = 'payload' where p.source_key = 'poolRows'",
    );
    await db.query(
      "insert into source_last_good (source_key, payload, fetched_at, updated_at) values ($1, $2::jsonb, $3::timestamptz, now())",
      ["stablecoins", JSON.stringify([{ date: 1 }]), "2027-01-01T00:00:00.000Z"],
    );
    const liveRead = await db.query("select payload from source_last_good where source_key = 'stablecoins'");
    console.log(JSON.stringify({
      migratedType: migrated.rows[0].data_type,
      migratedPayload: JSON.parse(migrated.rows[0].payload),
      rolledType: rolled.rows[0].data_type,
      rolledPayload: rolled.rows[0].payload,
      liveDate: liveRead.rows[0].payload[0].date,
    }));
    await db.close();
  `;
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
  const body = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as {
    migratedType: string;
    migratedPayload: unknown;
    rolledType: string;
    rolledPayload: unknown;
    liveDate: number;
  };
  expect(body.migratedType).toBe("text");
  expect(body.migratedPayload).toEqual({ rows: [{ pool: "SUI", tvl: 12.5 }], note: "kept" });
  expect(body.rolledType).toBe("jsonb");
  expect(body.rolledPayload).toEqual({ rows: [{ pool: "SUI", tvl: 12.5 }], note: "kept" });
  expect(body.liveDate).toBe(1);
});
