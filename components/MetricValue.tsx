"use client";

import { formatMetric } from "@/lib/format";
import type { Metric, Provenance } from "@/lib/types";
import { ProvenancePill } from "./ProvenancePill";

export function MetricValue({
  metric,
  privacy,
  kind = "usd",
  showPill = true,
  className = "",
}: {
  metric: Metric | null | undefined;
  privacy: boolean;
  kind?: "usd" | "sui" | "pct" | "pctPlain" | "pp" | "count" | "ratio" | "days" | "price";
  showPill?: boolean;
  className?: string;
}) {
  const formatted = formatMetric(metric, privacy, kind);
  const provenance: Provenance = formatted.unavailable
    ? "unavailable"
    : metric?.provenance ?? "unavailable";
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <span className="num">{formatted.text}</span>
      {showPill ? (
        <ProvenancePill
          provenance={provenance}
          title={metric?.reason ?? metric?.method ?? undefined}
        />
      ) : null}
    </span>
  );
}
