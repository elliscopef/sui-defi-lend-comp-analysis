import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

async function apply(db: PGlite, file: string) {
  await db.exec(await readFile(file, "utf8"));
}

it("migrates a dbeea89 jsonb store to text and rolls it back without data loss", async () => {
  const db = new PGlite();
  await apply(db, "migrations/001_source_last_good.sql");
  const payload = { rows: [{ pool: "SUI", tvl: 12.5 }], note: "kept" };
  await db.query(
    `insert into source_last_good (source_key, payload, fetched_at, updated_at)
     values ($1, $2::jsonb, $3::timestamptz, now())`,
    ["poolRows", JSON.stringify(payload), "2027-01-01T00:00:00.000Z"],
  );

  for (const file of [
    "migrations/002_content_fingerprint.sql",
    "migrations/003_source_freshness.sql",
    "migrations/004_freshness_fingerprint.sql",
    "migrations/005_payload_text.sql",
  ]) {
    await apply(db, file);
  }
  await apply(db, "migrations/005_payload_text.sql");

  const migrated = await db.query<{ payload: string; data_type: string }>(
    `select p.payload, c.data_type
       from source_last_good p
       join information_schema.columns c
         on c.table_name = 'source_last_good' and c.column_name = 'payload'
      where p.source_key = 'poolRows'`,
  );
  expect(migrated.rows[0]?.data_type).toBe("text");
  expect(JSON.parse(migrated.rows[0]?.payload ?? "null")).toEqual(payload);

  await apply(db, "migrations/rollback/payload_jsonb.sql");
  await apply(db, "migrations/rollback/payload_jsonb.sql");
  const rolled = await db.query<{ payload: { note: string }; data_type: string }>(
    `select p.payload, c.data_type
       from source_last_good p
       join information_schema.columns c
         on c.table_name = 'source_last_good' and c.column_name = 'payload'
      where p.source_key = 'poolRows'`,
  );
  expect(rolled.rows[0]?.data_type).toBe("jsonb");
  expect(rolled.rows[0]?.payload).toEqual(payload);

  await db.query(
    `insert into source_last_good (source_key, payload, fetched_at, updated_at)
     values ($1, $2::jsonb, $3::timestamptz, now())
     on conflict (source_key) do update
       set payload = excluded.payload,
           fetched_at = excluded.fetched_at,
           updated_at = now()`,
    ["stablecoins", JSON.stringify([{ date: 1 }]), "2027-01-01T00:00:00.000Z"],
  );
  const liveRead = await db.query<{ payload: Array<{ date: number }> }>(
    "select payload from source_last_good where source_key = 'stablecoins'",
  );
  expect(liveRead.rows[0]?.payload[0]?.date).toBe(1);
  await db.close();
});
