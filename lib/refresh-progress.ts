let done = 0;
let total = 0;
let active = false;

export function beginRefreshProgress(sourceTotal: number): void {
  done = 0;
  total = sourceTotal;
  active = true;
}

export function tickRefreshProgress(): void {
  if (!active) return;
  done = Math.min(total, done + 1);
}

export function finishRefreshProgress(): void {
  done = total;
  active = false;
}

export function getRefreshProgress(): { sources_done: number; sources_total: number; active: boolean } {
  return { sources_done: done, sources_total: total, active };
}
