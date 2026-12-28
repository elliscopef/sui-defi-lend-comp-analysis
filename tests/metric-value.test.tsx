/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MetricValue } from "../components/MetricValue";
import type { Metric } from "../lib/types";

describe("MetricValue zero-fabrication UI", () => {
  it("renders Unavailable dash for null metrics", () => {
    const metric: Metric = {
      value: null,
      unit: "usd",
      provenance: "unavailable",
      source: "defillama",
      as_of_utc: null,
      reason: "missing",
    };
    render(<MetricValue metric={metric} privacy={false} kind="usd" />);
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.queryByText("$0")).toBeNull();
    expect(screen.queryByText("0%")).toBeNull();
  });

  it("renders confirmed zero with Live", () => {
    const metric: Metric = {
      value: 0,
      unit: "pct",
      provenance: "live",
      source: "defillama",
      as_of_utc: "2026-12-28T17:00:00Z",
    };
    render(<MetricValue metric={metric} privacy={false} kind="pctPlain" />);
    expect(screen.getByText("0.00%")).toBeTruthy();
    expect(screen.getByText("Live")).toBeTruthy();
  });
});
