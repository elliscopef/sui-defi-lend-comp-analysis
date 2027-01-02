import { displayMetricValue } from "./metrics";
import type { Metric } from "./types";

export function formatUsd(value: number, compact = true): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (compact) {
    if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(abs >= 10_000_000_000 ? 1 : 2)}B`;
    if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(abs >= 100_000_000 ? 0 : 2)}M`;
    if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 2)}K`;
  }
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: abs < 10 ? 2 : 0,
    maximumFractionDigits: abs < 10 ? 4 : 2,
  })}`;
}

export function formatPct(value: number, digits = 2): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}%`;
}

export function formatPctPlain(value: number, digits = 2): string {
  return `${value.toFixed(digits)}%`;
}

export function formatPp(value: number, digits = 1): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)} pp`;
}

export function formatSui(value: number): string {
  return `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })} SUI`;
}

export function formatCount(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

export function formatRatio(value: number): string {
  if (!Number.isFinite(value)) return "∞";
  return `${value.toFixed(1)}×`;
}

export function formatMetric(
  m: Metric | null | undefined,
  privacy: boolean,
  kind: "usd" | "sui" | "pct" | "pctPlain" | "pp" | "count" | "ratio" | "days" | "price" | "token" = "usd",
): { text: string; unavailable: boolean } {
  if (!m) return { text: "—", unavailable: true };
  return displayMetricValue(m.value, (n) => {
    if (privacy && (kind === "usd" || kind === "sui" || kind === "price" || m.unit === "usd" || m.unit === "sui")) {
      return "••••";
    }
    switch (kind) {
      case "usd":
        return formatUsd(n);
      case "price":
        return formatUsd(n, false);
      case "sui":
        return formatSui(n);
      case "pct":
        return formatPct(n);
      case "pctPlain":
        return formatPctPlain(n);
      case "pp":
        return formatPp(n);
      case "count":
        return formatCount(n);
      case "token":
        return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
      case "ratio":
        return formatRatio(n);
      case "days":
        return `${n.toFixed(1)}d`;
      default:
        return String(n);
    }
  });
}

export function maskActionText(text: string, privacy: boolean): string {
  if (!privacy) return text;
  return text.replace(/\$[\d,.]+[KMB]?/g, "••••").replace(/[\d,.]+ SUI/g, "••••");
}
