import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { sql, sqlExecForTests } from "../lib/db";

async function apply(file: string) {
  await sqlExecForTests(await readFile(file, "utf8"));
}

it("expands a dbeea89 jsonb store and lets dbeea89 read and write after the migration", async () => {
  await sql("drop schema if exists mig_dbeea89 cascade");
  await sql("create schema mig_dbeea89");
  await sql("set search_path to mig_dbeea89");
  try {
    await apply("migrations/001_source_last_good.sql");
    const payload = { rows: [{ pool: "SUI", tvl: 12.5 }], note: "kept" };
    await sql(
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
    ]) {
      await apply(file);
    }
    const migrated = await sql<{ payload: { note: string }; payload_text: string; data_type: string }>(
      "select payload, payload_text, pg_typeof(payload)::text as data_type from source_last_good where source_key = 'poolRows'",
    );
    expect(migrated[0]?.data_type).toBe("jsonb");
    expect(migrated[0]?.payload).toEqual(payload);
    expect(JSON.parse(migrated[0]?.payload_text ?? "null")).toEqual(payload);

    await sql(
      `insert into source_last_good (source_key, payload, payload_text, fetched_at, updated_at)
       values ($1, $2::jsonb, $2, $3::timestamptz, now())`,
      ["stablecoins", JSON.stringify([{ date: 2 }]), "2027-01-01T00:00:01.000Z"],
    );
    const legacyRead = await sql<{ payload: Array<{ date: number }> }>(
      "select payload, fetched_at from source_last_good where source_key = 'stablecoins'",
    );
    expect(legacyRead[0]?.payload[0]?.date).toBe(2);

    await sql(
      `insert into source_last_good (source_key, payload, fetched_at, updated_at)
       values ($1, $2::jsonb, $3::timestamptz, now())
       on conflict (source_key) do update
         set payload = excluded.payload,
             fetched_at = excluded.fetched_at,
             updated_at = now()`,
      ["stablecoins", JSON.stringify([{ date: 3 }]), "2027-01-01T00:00:02.000Z"],
    );
    const afterLegacyWrite = await sql<{ payload: Array<{ date: number }> }>(
      "select payload from source_last_good where source_key = 'stablecoins'",
    );
    expect(afterLegacyWrite[0]?.payload[0]?.date).toBe(3);
  } finally {
    await sql("set search_path to public");
    await sql("drop schema if exists mig_dbeea89 cascade");
  }
});
