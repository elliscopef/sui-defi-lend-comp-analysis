export function formatEt(
  isoUtc: string | null | undefined,
  opts?: { withSeconds?: boolean },
): string {
  if (!isoUtc) return "—";
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return "—";
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: opts?.withSeconds ? "2-digit" : undefined,
    hour12: true,
  }).format(date);
  return `${formatted} ET`;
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
