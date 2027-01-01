import type { Provenance, SourceStatus } from "@/lib/types";
import { useSourceMode } from "./source-mode";

const STYLES: Record<Provenance | SourceStatus, string> = {
  live: "text-[#15806C] bg-[#E8FBF4]",
  estimated: "text-[#15806C] bg-transparent border border-[#15806C]",
  partial: "text-[#15806C] bg-transparent border border-[#15806C]",
  stale: "text-[#D97706] bg-[rgba(217,119,6,0.08)]",
  unavailable: "text-[rgba(10,23,20,0.45)] bg-[rgba(10,23,20,0.04)]",
};

const LABELS: Record<Provenance | SourceStatus, string> = {
  live: "Live",
  estimated: "Estimated",
  partial: "Partial",
  stale: "Stale",
  unavailable: "Unavailable",
};

export function ProvenancePill({
  provenance,
  title,
  label,
}: {
  provenance: Provenance | SourceStatus;
  title?: string;
  label?: string | null;
}) {
  const mode = useSourceMode();
  const shown = label || (provenance === "live" && mode === "replay" ? "Replay" : LABELS[provenance]);
  return (
    <span
      title={title}
      aria-label={`${shown} status`}
      className={`num inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] ${STYLES[provenance]}`}
    >
      {provenance === "live" ? (
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#0DC3A4]" />
      ) : null}
      {shown}
    </span>
  );
}
