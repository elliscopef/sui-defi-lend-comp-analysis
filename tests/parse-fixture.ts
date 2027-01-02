import { readFileSync, statSync } from "node:fs";
import { Worker } from "node:worker_threads";

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (data: unknown) => void; reject: (error: Error) => void }>();

function parseInWorker(path: string): Promise<unknown> {
  if (!worker) {
    worker = new Worker(new URL("../lib/replay-parse-worker.mjs", import.meta.url));
    worker.unref();
    worker.on("message", (message: { id: number; data?: unknown; error?: string }) => {
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error));
      else item.resolve(message.data);
    });
    worker.on("error", (error) => {
      for (const item of pending.values()) item.reject(error);
      pending.clear();
      worker = null;
    });
  }
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker?.postMessage({ id, path });
  });
}

export async function readJsonFixture<T>(path: string): Promise<T> {
  if (statSync(path).size > 1_000_000) return (await parseInWorker(path)) as T;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}
