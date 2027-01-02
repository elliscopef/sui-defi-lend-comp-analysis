const etFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const etFormatSeconds = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});
const etCache = new Map<string, string>();

export function formatEt(
  isoUtc: string | null | undefined,
  opts?: { withSeconds?: boolean },
): string {
  if (!isoUtc) return "—";
  const cacheKey = opts?.withSeconds ? `${isoUtc}|s` : isoUtc;
  const cached = etCache.get(cacheKey);
  if (cached) return cached;
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return "—";
  const formatted = `${(opts?.withSeconds ? etFormatSeconds : etFormat).format(date)} ET`;
  if (etCache.size > 2048) etCache.clear();
  etCache.set(cacheKey, formatted);
  return formatted;
}

export function formatEtDate(isoUtc: string | null | undefined): string {
  if (!isoUtc) return "—";
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return "—";
  return `${new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date)} ET`;
}

export function unixToIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

export function daysRemaining(endUtc: string, now = Date.now()): number {
  const end = new Date(endUtc).getTime();
  return (end - now) / 86400000;
}

export function countdownParts(endUtc: string, now = Date.now()): {
  days: number;
  hours: number;
  ended: boolean;
  totalMs: number;
} {
  const totalMs = new Date(endUtc).getTime() - now;
  if (totalMs <= 0) return { days: 0, hours: 0, ended: true, totalMs };
  const totalHours = Math.floor(totalMs / 3600000);
  return {
    days: Math.floor(totalHours / 24),
    hours: totalHours % 24,
    ended: false,
    totalMs,
  };
}
