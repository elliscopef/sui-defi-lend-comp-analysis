import { readFile } from "node:fs/promises";
import pg from "pg";

const url = process.env.DATABASE_URL?.trim() ?? "";
if (url === "") {
  console.log("rollback: DATABASE_URL is empty, nothing to do");
  process.exit(0);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL_UNPOOLED?.trim() || url });
await client.connect();
try {
  await client.query("begin");
  await client.query(await readFile("migrations/rollback/payload_jsonb.sql", "utf8"));
  await client.query("delete from schema_migrations where name = '005_payload_text.sql'");
  await client.query("commit");
  console.log("rollback: payload restored to jsonb for dbeea89");
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  await client.end();
}
