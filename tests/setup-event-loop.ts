import { monitorEventLoopDelay } from "node:perf_hooks";
import { afterAll } from "vitest";
import { closeLocalDbForTests } from "@/lib/db";

const delay = monitorEventLoopDelay({ resolution: 20 });
delay.enable();

afterAll(async () => {
  delay.disable();
  const maxMs = delay.max / 1e6;
  console.log(`event-loop max ms ${maxMs.toFixed(1)}`);
  await closeLocalDbForTests();
});
