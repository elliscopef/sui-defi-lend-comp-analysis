import { readFileSync } from "node:fs";
import { parentPort } from "node:worker_threads";

parentPort.on("message", (message) => {
  try {
    const data = JSON.parse(readFileSync(message.path, "utf8"));
    parentPort.postMessage({ id: message.id, data });
  } catch (error) {
    parentPort.postMessage({ id: message.id, error: error instanceof Error ? error.message : String(error) });
  }
});
