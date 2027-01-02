import { readdir, readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite(workerData?.dataDir ?? undefined);

async function migrate() {
  await db.exec("create table if not exists schema_migrations (name text primary key)");
  const done = new Set((await db.query("select name from schema_migrations")).rows.map((row) => row.name));
  const files = (await readdir("migrations").catch(() => [])).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files.filter((item) => !done.has(item))) {
    const migration = await readFile(`migrations/${file}`, "utf8");
    await db.transaction(async (tx) => {
      await tx.exec(migration);
      await tx.query("insert into schema_migrations (name) values ($1)", [file]);
    });
  }
}

const ready = migrate();

parentPort.on("message", async (message) => {
  try {
    await ready;
    if (message.kind === "batch") {
      const rows = [];
      try {
        for (const step of message.steps) {
          if (step.kind === "exec") {
            await db.exec(step.text);
            rows.push([]);
          } else {
            rows.push((await db.query(step.text, step.params ?? [])).rows);
          }
        }
        parentPort.postMessage({ id: message.id, rows });
      } catch (error) {
        await db.exec("rollback").catch(() => undefined);
        parentPort.postMessage({ id: message.id, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (message.kind === "exec") {
      await db.exec(message.text);
      parentPort.postMessage({ id: message.id, rows: [] });
      return;
    }
    const result = await db.query(message.text, message.params ?? []);
    parentPort.postMessage({ id: message.id, rows: result.rows });
  } catch (error) {
    parentPort.postMessage({ id: message.id, error: error instanceof Error ? error.message : String(error) });
  }
});
