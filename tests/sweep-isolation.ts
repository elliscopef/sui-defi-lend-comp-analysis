import { beginTestTransaction, rollbackTestTransaction } from "../lib/db";
import { resetDashboardMemory } from "../lib/dashboard-store";
import { restoreLastGoodMemory, snapshotLastGoodMemory } from "../lib/last-good-store";

export async function withSeededCase<T>(run: () => Promise<T>): Promise<T> {
  const snapshot = snapshotLastGoodMemory();
  resetDashboardMemory();
  await beginTestTransaction();
  try {
    return await run();
  } finally {
    await rollbackTestTransaction();
    restoreLastGoodMemory(snapshot);
    resetDashboardMemory();
  }
}
