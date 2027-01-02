/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { DashboardApp } from "../components/DashboardApp";
import { buildDashboardPayload } from "../lib/build-payload";
import type { FetchBundle } from "../lib/fetch-bundle";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

const views = ["pulse", "macro", "subsidies", "pools", "strategy", "methodology"] as const;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SENTINEL round 23 replay labels", () => {
  it("renders all 6 views in replay mode with no Live text", async () => {
    const bundle = JSON.parse(readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8")) as FetchBundle;
    const payload = buildDashboardPayload(bundle, "initial");
    payload.meta.source_mode = "replay";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/version")) {
          return new Response(JSON.stringify({ commit: "test", built_at_utc: null, source_mode: "replay" }), { status: 200 });
        }
        return new Response(JSON.stringify(payload), { status: 200 });
      }),
    );

    for (const view of views) {
      const rendered = render(<DashboardApp view={view} />);
      await waitFor(() => {
        expect(rendered.container.textContent).toContain("Replay");
      });
      expect(rendered.container.textContent ?? "").not.toContain("Live");
      rendered.unmount();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
});
