"use client";

// Macro series are capped at the latest 120 daily points, so the longest honest window is 120D.
type Timeframe = "7D" | "30D" | "90D" | "120D";
const TIMEFRAMES: readonly Timeframe[] = ["7D", "30D", "90D", "120D"];
const TIMEFRAME_DAYS: Record<Timeframe, number> = { "7D": 7, "30D": 30, "90D": 90, "120D": 120 };

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { MetricValue } from "@/components/MetricValue";
import { ProvenancePill } from "@/components/ProvenancePill";
import { replaySafeText, SourceModeProvider } from "@/components/source-mode";
import { shareOf, sumKnown } from "@/lib/display-sums";
import { formatPct, formatUsd, maskActionText } from "@/lib/format";
import { countdownParts, formatEt, formatEtDate } from "@/lib/time";
import {
  buildStrategyComparison,
  DEFAULT_STRATEGY_ASSUMPTIONS,
  sanitizeAssumptionNumber,
  type StrategyAssumptions,
} from "@/lib/strategy";
import type {
  DashboardPayload,
  Metric,
  PoolRow,
  ProtocolId,
  ProtocolRow,
  SubsidyCampaign,
} from "@/lib/types";

type View = "pulse" | "macro" | "subsidies" | "pools" | "strategy" | "methodology";

const VIEWS: { id: View; href: string; label: string }[] = [
  { id: "pulse", href: "/pulse", label: "Pulse" },
  { id: "macro", href: "/macro", label: "Macro" },
  { id: "subsidies", href: "/subsidies", label: "War Room" },
  { id: "pools", href: "/pools", label: "Pools" },
  { id: "strategy", href: "/strategy", label: "Strategy" },
  { id: "methodology", href: "/methodology", label: "Methodology" },
];

const PROTOCOL_COLOR: Record<ProtocolId, string> = {
  navi: "#0DC3A4",
  suilend: "#0A1714",
  fluid: "#B5A1DF",
  current: "#E98797",
};

const POSTURE_LABEL: Record<string, string> = {
  aggressive: "AGGRESSIVE",
  selective_offense: "SELECTIVE OFFENSE",
  balanced: "BALANCED",
  conservative: "CONSERVATIVE",
  insufficient_data: "INSUFFICIENT DATA",
};

function worstSource(payload: DashboardPayload | null) {
  if (!payload) return "unavailable" as const;
  const statuses = payload.meta.sources.map((s) => s.status);
  if (statuses.includes("unavailable")) return "unavailable" as const;
  if (statuses.includes("stale")) return "stale" as const;
  return "live" as const;
}

export function DashboardApp({ view }: { view: View }) {
  const [payload, setPayload] = useState<DashboardPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshLabel, setRefreshLabel] = useState("↻ Refresh Data");
  const [buildInfo, setBuildInfo] = useState<{ commit: string; built_at_utc: string | null } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [privacy, setPrivacy] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  const [timeframe, setTimeframe] = useState<Timeframe>("30D");
  const [now, setNow] = useState(Date.now());
  const [dim, setDim] = useState(false);

  useEffect(() => {
    const stored = window.localStorage.getItem("navi-intel-privacy");
    if (stored === "1") setPrivacy(true);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const load = useCallback(async (refresh: boolean) => {
    let progressTimer: number | undefined;
    if (refresh) {
      setRefreshing(true);
      setDim(true);
      setRefreshLabel("Refreshing… 0/0");
      progressTimer = window.setInterval(() => {
        void fetch("/api/dashboard/progress", { cache: "no-store" })
          .then((res) => (res.ok ? res.json() : null))
          .then((progress) => {
            if (!progress) return;
            setRefreshLabel(`Refreshing… ${progress.sources_done}/${progress.sources_total}`);
          })
          .catch(() => undefined);
      }, 250);
    } else {
      setLoading(true);
    }
    try {
      const res = await fetch(refresh ? "/api/dashboard/refresh" : "/api/dashboard", {
        method: refresh ? "POST" : "GET",
        cache: "no-store",
      });
      const json = (await res.json()) as DashboardPayload & {
        cooldown?: boolean;
        cooldownRemainingMs?: number;
        error?: string;
      };
      if (res.status === 401) {
        setError("Unauthorized");
        return;
      }
      if (json.cooldown) {
        setToast(`Refresh cooldown · retry in ${Math.ceil((json.cooldownRemainingMs ?? 0) / 1000)}s`);
        setPayload(json);
        return;
      }
      if (!res.ok && !json.sections) {
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      setPayload(json);
      setError(null);
      if (!refresh) setRefreshLabel(json.meta.source_mode === "replay" ? "↻ Refresh Replay Data" : "↻ Refresh Live Data");
      if (refresh) {
        setRefreshLabel(
          `✓ Updated ${json.meta.refresh.sources_done}/${json.meta.refresh.sources_total}`,
        );
        setToast(`${json.meta.source_mode === "replay" ? "Replay" : "Live"} data updated · ${formatEt(json.valuationTimestampUtc)}`);
        window.setTimeout(() => setRefreshLabel(json.meta.source_mode === "replay" ? "↻ Refresh Replay Data" : "↻ Refresh Live Data"), 3000);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Refresh failed");
      setRefreshLabel("✕ Refresh failed · Retry");
    } finally {
      if (progressTimer !== undefined) window.clearInterval(progressTimer);
      setLoading(false);
      setRefreshing(false);
      setDim(false);
    }
  }, []);

  useEffect(() => {
    void fetch("/api/version", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json?.commit) setBuildInfo(json);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible" && !refreshing) void load(false);
    }, 300_000);
    return () => window.clearInterval(id);
  }, [load, refreshing]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(id);
  }, [toast]);

  const freshness = worstSource(payload);
  const asOf = payload ? formatEt(payload.valuationTimestampUtc) : "—";

  const sourceMode = payload?.meta.source_mode === "replay" ? "replay" : "live";

  return (
    <SourceModeProvider mode={sourceMode}>
    <div className="min-h-screen bg-[var(--paper)] text-[var(--ink)]">
      <header className="sticky top-0 z-30 border-b border-[var(--hairline)] bg-[rgba(252,252,252,0.85)] backdrop-blur">
        <div className="shell flex min-h-16 flex-wrap items-center justify-between gap-3 py-3">
          <div className="flex items-center gap-3">
            <div>
              <div className="display text-[16px] leading-5">NAVI Intel</div>
              <div className="text-[13px] text-[var(--ink-muted)]">Sui DeFi Competitive OS</div>
            </div>
            <span className="rounded-full border border-[var(--hairline)] px-2 py-0.5 text-[11px] uppercase tracking-[0.06em]">
              Private
            </span>
          </div>
          <nav className="flex max-w-full gap-1 overflow-x-auto">
            {VIEWS.map((item) => (
              <Link
                key={item.id}
                href={item.href}
                aria-label={item.label}
                aria-current={view === item.id ? "page" : undefined}
                className={`rounded-lg px-3 py-1.5 text-[13px] ${
                  view === item.id
                    ? "bg-[var(--mint-wash)] text-[var(--deep-teal)]"
                    : "text-[var(--ink-muted)]"
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setHealthOpen((v) => !v)}
              aria-expanded={healthOpen}
              aria-label="Toggle data source health"
              className="num inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--hairline)] px-3 py-1 text-[12px]"
            >
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{
                  background:
                    freshness === "live" ? "#0DC3A4" : freshness === "stale" ? "#D97706" : "#DC2626",
                }}
              />
              {payload?.meta.source_mode === "replay" ? "Replay" : freshness === "live" ? "Live" : freshness === "stale" ? "Stale" : "Unavailable"} · Updated {asOf}
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void load(true)}
              aria-label={payload?.meta.source_mode === "replay" ? "Refresh replay data" : "Refresh live data"}
              className="h-9 whitespace-nowrap rounded-lg bg-[#0DC3A4] px-3 text-[13px] text-[#0A1714] hover:bg-[#15806C] hover:text-[#FCFCFC] disabled:opacity-60"
            >
              {refreshLabel}
            </button>
            {view === "macro" ? (
              <div className="hidden items-center gap-1 md:flex" role="group" aria-label="Chart timeframe">
                {TIMEFRAMES.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTimeframe(tf)}
                    aria-label={`Show ${tf} timeframe`}
                    aria-pressed={timeframe === tf}
                    className={`num rounded-md px-2 py-1 text-[11px] ${
                      timeframe === tf ? "bg-[var(--mint-wash)] text-[var(--deep-teal)]" : "text-[var(--ink-muted)]"
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            ) : null}
            <button
              type="button"
              onClick={() => {
                const next = !privacy;
                setPrivacy(next);
                window.localStorage.setItem("navi-intel-privacy", next ? "1" : "0");
              }}
              aria-label={privacy ? "Turn privacy mode off" : "Turn privacy mode on"}
              aria-pressed={privacy}
              className="h-9 rounded-lg border border-[var(--hairline)] px-3 text-[13px]"
            >
              {privacy ? "Privacy On" : "Privacy"}
            </button>
          </div>
        </div>
        {healthOpen && payload ? <SourceHealth payload={payload} /> : null}
      </header>

      <main className={`shell py-8 ${dim ? "opacity-70" : ""}`}>
        {loading && !payload ? (
          <div className="card">Loading live Sui DeFi intelligence…</div>
        ) : null}
        {error && !payload ? <div className="card text-[var(--risk)]">{error}</div> : null}
        {payload && payload.meta.source_mode && payload.meta.source_mode !== "live" ? (
          <div className="mb-6 rounded-lg border border-[var(--warning)] bg-[var(--warning)] px-4 py-3 text-[14px] text-white">
            Replay data is not live. This dashboard is showing recorded responses, and no baseline will be saved.
          </div>
        ) : null}
        {payload ? <HealthBanner payload={payload} /> : null}
        {payload?.meta.notes?.length ? (
          <p className="mb-6 text-[12px] text-[var(--ink-muted)]">{replaySafeText(payload.meta.notes.join(" · "), sourceMode)}</p>
        ) : null}
        {payload && view === "pulse" ? <PulseView payload={payload} privacy={privacy} now={now} /> : null}
        {payload && view === "macro" ? (
          <MacroView payload={payload} privacy={privacy} timeframe={timeframe} />
        ) : null}
        {payload && view === "subsidies" ? (
          <SubsidyView payload={payload} privacy={privacy} now={now} />
        ) : null}
        {payload && view === "pools" ? <PoolsView payload={payload} privacy={privacy} /> : null}
        {payload && view === "strategy" ? <StrategyView payload={payload} privacy={privacy} /> : null}
        {payload && view === "methodology" ? <MethodologyView payload={payload} /> : null}
      </main>

      <footer className="shell pb-6 text-[12px] text-[var(--ink-muted)]">
        Build {buildInfo?.commit ?? "unknown"}
        {buildInfo?.built_at_utc ? ` · ${buildInfo.built_at_utc}` : ""}
      </footer>

      {toast ? (
        <div className="fixed bottom-4 right-4 rounded-lg border border-[var(--hairline)] bg-[var(--surface)] px-4 py-2 text-[13px] shadow-sm">
          {toast}
        </div>
      ) : null}
    </div>
    </SourceModeProvider>
  );
}

function HealthBanner({ payload }: { payload: DashboardPayload }) {
  const bad = payload.meta.sources.filter((s) => s.status !== "live");
  const scanning = payload.sections.users.data?.onchain_index?.status === "scanning";
  if (!bad.length && payload.overallStatus === "ok" && !scanning) {
    return (
      <div className="mb-6 rounded-lg border border-[var(--hairline-active)] bg-[var(--mint-wash)] px-4 py-3 text-[13px]">
        Data health: all sources {payload.meta.source_mode === "replay" ? "replay" : "live"} · updated {formatEt(payload.valuationTimestampUtc)}
        {payload.meta.last_good_store
          ? ` · last-good store ${payload.meta.last_good_store.durable ? "durable" : "not durable"} (${payload.meta.last_good_store.kind})${payload.meta.last_good_store.status === "degraded" ? " · saved timestamp unavailable" : payload.meta.last_good_store.saved_at_utc ? ` · saved ${formatEt(payload.meta.last_good_store.saved_at_utc)}` : ""}`
          : ""}
      </div>
    );
  }
  return (
    <div className="mb-6 rounded-lg border border-[var(--warning)] px-4 py-3 text-[13px] text-[var(--warning)]">
      Data health: {payload.overallStatus}
      {scanning ? " · on-chain user index still scanning" : ""}
      {bad.length ? ` · ${bad.map((s) => `${s.name} ${s.status}`).join(", ")}` : ""}
      {(payload.sections.pools.warnings ?? []).filter((warning) => warning.startsWith("Core pool missing:")).map((warning) => ` · ${warning}`).join("")}
      {payload.meta.served_from_last_good || payload.overallStatus === "error"
        ? ` · showing last good data from ${formatEt(payload.meta.last_good_utc ?? payload.valuationTimestampUtc)}`
        : ""}
      {payload.meta.last_good_store
        ? ` · last-good store ${payload.meta.last_good_store.durable ? "durable" : "not durable"} (${payload.meta.last_good_store.kind})${payload.meta.last_good_store.status === "degraded" ? " · saved timestamp unavailable" : payload.meta.last_good_store.saved_at_utc ? ` · saved ${formatEt(payload.meta.last_good_store.saved_at_utc)}` : ""}`
        : ""}
    </div>
  );
}

function SourceHealth({ payload }: { payload: DashboardPayload }) {
  return (
    <div className="shell pb-3">
      <div className="card table-wrap">
        <table aria-label="Data source health">
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col">Status</th>
              <th scope="col">Last success (ET)</th>
              <th scope="col" className="num">Cache age</th>
              <th scope="col" className="num">Latency</th>
              <th scope="col">Note</th>
            </tr>
          </thead>
          <tbody>
            {payload.meta.sources.map((s) => (
              <tr key={s.key}>
                <td>{s.name}</td>
                <td>
                  <ProvenancePill provenance={s.status} />
                </td>
                <td className="num">
                  {payload.meta.last_good_store?.status === "degraded" ? "—" : formatEt(s.last_success_utc)}
                </td>
                <td className="num">{s.cache_age_s}s</td>
                <td className="num">{s.latency_ms} ms</td>
                <td className="text-[12px] text-[var(--ink-muted)]">
                  {s.error ?? s.fallback ?? "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-3 text-[12px]">
          <Link href="/methodology" className="text-[var(--deep-teal)]">
            View methodology →
          </Link>
        </div>
      </div>
    </div>
  );
}

function PulseView({
  payload,
  privacy,
  now,
}: {
  payload: DashboardPayload;
  privacy: boolean;
  now: number;
}) {
  const engine = payload.decision_engine;
  const macro = payload.sections.macro.data;
  const protocols = payload.sections.protocols.data ?? [];
  const campaigns = (payload.sections.subsidies.data ?? [])
    .filter(isActiveCampaign)
    .filter((c) => c.protocol_id !== "navi")
    .sort((a, b) => (a.days_remaining.value ?? 999) - (b.days_remaining.value ?? 999))
    .slice(0, 3);
  const posture = POSTURE_LABEL[engine.posture] ?? engine.posture;
  const wash =
    engine.posture === "aggressive"
      ? "bg-[var(--mint-wash)]"
      : engine.posture === "selective_offense"
        ? "bg-[var(--mint-wash)]"
        : "bg-[var(--surface)]";

  return (
    <div className="flex flex-col gap-8">
      <section className={`card ${wash} ${engine.posture === "conservative" ? "border-l-4 border-l-[var(--warning)]" : ""}`}>
        {engine.guardrail_overrides.map((g) => (
          <div key={g.id} className="mb-3 text-[13px] text-[var(--warning)]">
            {g.id}: {g.reason}
          </div>
        ))}
        {engine.confidence === "degraded" ? (
          <div className="mb-3 text-[13px] text-[var(--warning)]">
            Signal based on partial data — coverage {engine.coverage_pct}%
          </div>
        ) : null}
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <div className="micro">Executive posture</div>
            <div className="display mt-2 text-[40px] leading-[44px]">{posture}</div>
            <div className="num mt-2 text-[28px] leading-8">
              {engine.score === null ? "—" : engine.score.toFixed(1)} / 100
            </div>
            <div className="relative mt-3 h-2 rounded-full bg-[rgba(10,23,20,0.06)]">
              <div
                className="h-2 rounded-full bg-[#0DC3A4]"
                style={{ width: `${Math.max(0, Math.min(100, engine.score ?? 0))}%` }}
              />
              {[35, 55, 75].map((tick) => (
                <span
                  key={tick}
                  className="absolute top-[-4px] h-4 w-px bg-[var(--ink)]"
                  style={{ left: `${tick}%` }}
                />
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-2 text-[12px]">
              <span className="rounded-full bg-[var(--mint-wash)] px-2 py-1">
                Confidence: {engine.confidence}
              </span>
              <span className="num text-[var(--ink-muted)]">
                {engine.coverage_pct}% of score weight {payload.meta.source_mode === "replay" ? "replay" : "live"}
              </span>
            </div>
            <p className="mt-3 text-[14px] leading-5">{engine.summary}</p>
            <div className="num mt-2 text-[12px] text-[var(--ink-muted)]">
              as of {formatEt(payload.valuationTimestampUtc)}
            </div>
          </div>
          <div className="lg:col-span-4">
            {engine.pillars.map((p) => (
              <div key={p.id} className="mb-3">
                <div className="flex items-center justify-between text-[12px]">
                  <span>{p.name}</span>
                  <span className="num">
                    {p.score === null ? "—" : p.score.toFixed(1)} / {p.max}
                    {p.renormalized ? " · renormalized" : ""}
                  </span>
                </div>
                <div className="mt-1 h-2 rounded-full bg-[rgba(10,23,20,0.06)]">
                  <div
                    className="h-2 rounded-full bg-[#0DC3A4]"
                    style={{ width: `${p.score === null ? 0 : (p.score / p.max) * 100}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="lg:col-span-3">
            <div className="micro">Why this signal</div>
            <ul className="mt-2 space-y-2 text-[13px]">
              {engine.drivers.map((d) => (
                <li key={d.sub_metric_id}>
                  {d.direction === "offense" ? "▲" : "▼"} {d.text}
                </li>
              ))}
            </ul>
            <div className="micro mt-4">Recommended actions</div>
            <div className="mt-2 space-y-2">
              {engine.recommended_actions.map((a) => (
                <Link
                  key={a.action_id}
                  href={a.evidence_view}
                  className="block rounded-lg border border-[var(--hairline)] p-3 text-[13px]"
                >
                  <div className="num text-[11px] text-[var(--ink-muted)]">{a.trigger_rule_id}</div>
                  {maskActionText(a.text, privacy)}
                </Link>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Kpi title="Chain TVL" metric={macro?.chain_tvl_usd} delta={macro?.chain_tvl_7d_pct} privacy={privacy} />
        <Kpi
          title="Stablecoin Supply"
          metric={macro?.stablecoin_supply_usd}
          delta={macro?.stablecoin_30d_pct}
          privacy={privacy}
        />
        <Kpi
          title="Net Bridge Flow"
          metric={macro?.net_bridge_flow_7d_usd}
          delta={macro?.net_bridge_flow_30d_usd}
          privacy={privacy}
          deltaKind="usd"
        />
        <Kpi title="SUI Price" metric={macro?.sui_price_usd} delta={macro?.sui_price_24h_pct} privacy={privacy} price />
        <Kpi title="DEX Volume" metric={macro?.dex_volume_24h_usd} delta={macro?.dex_volume_7d_pct} privacy={privacy} />
      </section>

      <Scorecard protocols={protocols} privacy={privacy} />

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="card">
          <div className="micro">Nearest competitor cliffs</div>
          <div className="mt-3 space-y-3">
            {campaigns.length === 0 ? (
              <div className="text-[13px] text-[var(--ink-muted)]">No active competitor Merkl campaigns.</div>
            ) : (
              campaigns.map((c) => {
                const cd = countdownParts(c.end_utc, now);
                const hot = !cd.ended && cd.days <= 14;
                const cliff = payload.war_room?.cliffs.find((item) => item.campaign_id === c.campaign_id);
                return (
                  <Link
                    key={c.campaign_id}
                    href="/subsidies"
                    className={`block rounded-lg border p-3 ${hot ? "border-[var(--warning)]" : "border-[var(--hairline)]"}`}
                  >
                    <div className="flex justify-between gap-3">
                      <div>
                        <div className="text-[13px]">{c.name}</div>
                        <div className="text-[12px] text-[var(--ink-muted)]">
                          {c.protocol_id} · {c.target_pool}
                          {hot ? " · Capture window" : cd.days <= 21 ? " · Prepare" : ""}
                        </div>
                        <div className="mt-1 text-[12px] text-[var(--ink-muted)]">
                          Merkl opportunity TVL{" "}
                          {privacy
                            ? "••••"
                            : c.tvl_at_risk_usd.value === null
                              ? "—"
                              : formatUsd(c.tvl_at_risk_usd.value)}
                          {" · "}
                          Gross supplied{" "}
                          {privacy
                            ? "••••"
                            : (() => {
                                const pool = (payload.sections.pools.data ?? []).find(
                                  (row) =>
                                    row.protocol_id === c.protocol_id &&
                                    row.asset_symbol.toUpperCase() === c.target_pool.toUpperCase(),
                                );
                                return pool?.supplied_usd.value == null ? "—" : formatUsd(pool.supplied_usd.value);
                              })()}
                          {" · "}
                          Post-cliff APY{" "}
                          {cliff?.post_cliff_apy_pct == null ? "—" : `${cliff.post_cliff_apy_pct.toFixed(2)}%`}
                        </div>
                      </div>
                      <div className="num text-right">
                        {cd.ended ? "Ended" : `${cd.days}d ${cd.hours}h`}
                        <div className="text-[12px] text-[var(--ink-muted)]">
                          {privacy ? "••••" : c.daily_burn_usd.value === null ? "—" : formatUsd(c.daily_burn_usd.value)}
                          /day
                        </div>
                      </div>
                    </div>
                  </Link>
                );
              })
            )}
            <Link href="/subsidies" className="text-[13px] text-[var(--deep-teal)]">
              Open War Room →
            </Link>
          </div>
        </div>
        <div className="card">
          <div className="micro">Data coverage</div>
          <ul className="mt-3 space-y-2 text-[13px]">
            {engine.pillars.flatMap((p) =>
              p.sub_metrics.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2">
                  <span>
                    {s.rule_id} {s.name}
                  </span>
                  <ProvenancePill provenance={s.available ? s.input_value.provenance : "unavailable"} />
                </li>
              )),
            )}
          </ul>
        </div>
      </section>
    </div>
  );
}

/** Active campaigns always carry a valid end time; campaigns with a malformed one are status "unknown". */
function isActiveCampaign(c: SubsidyCampaign): c is SubsidyCampaign & { end_utc: string } {
  return c.status === "active" && c.end_utc !== null;
}

function Kpi({
  title,
  metric,
  delta,
  privacy,
  price,
  deltaKind = "pct",
}: {
  title: string;
  metric?: Metric;
  delta?: Metric;
  privacy: boolean;
  price?: boolean;
  deltaKind?: "pct" | "usd";
}) {
  const d = delta?.value ?? null;
  return (
    <div className="card p-4">
      <div className="micro">{title}</div>
      <div className="mt-2 flex flex-col items-start gap-1 text-[22px]">
        <MetricValue metric={metric} privacy={privacy} kind={price ? "price" : "usd"} showPill={false} />
        <ProvenancePill provenance={metric?.value === null || metric?.value === undefined ? "unavailable" : metric.provenance} title={metric?.method ?? metric?.reason} />
      </div>
      <div
        className="num mt-1 text-[12px]"
        style={{ color: d === null ? "var(--ink-muted)" : d >= 0 ? "#15806C" : "#DC2626" }}
      >
        {d === null ? "—" : `${d >= 0 ? "▲" : "▼"} ${deltaKind === "usd" ? (privacy ? "••••" : formatUsd(d)) : formatPct(d)}`}
      </div>
    </div>
  );
}

function Scorecard({ protocols, privacy }: { protocols: ProtocolRow[]; privacy: boolean }) {
  const [open, setOpen] = useState(false);
  const sorted = useMemo(() => {
    const rows = [...protocols];
    rows.sort((a, b) => (b.tvl_usd.value ?? -Infinity) - (a.tvl_usd.value ?? -Infinity));
    return rows;
  }, [protocols]);

  return (
    <section className="card table-wrap scorecard">
      <div className="mb-3 flex items-center justify-between">
        <div className="micro">Four-protocol head-to-head</div>
        <span className="text-[12px] text-[var(--ink-muted)]">Sorted by TVL</span>
      </div>
      <table aria-label="Four-protocol head-to-head">
        <thead>
          <tr>
            <th scope="col">Protocol</th>
            <th scope="col" className="num">TVL</th>
            <th scope="col" className="num">Active Borrows</th>
            <th scope="col" className="num">Utilization</th>
            <th scope="col" className="num">30d Revenue</th>
            <th scope="col" className="num">Subsidies</th>
            <th scope="col" className="num">Rev / $1M TVL</th>
            <th scope="col" className="num">Market Share</th>
            <th scope="col" className="num">7d TVL Δ</th>
            <th scope="col">Users</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <FragmentRow key={row.id} row={row} privacy={privacy} open={open} setOpen={setOpen} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function FragmentRow({
  row,
  privacy,
  open,
  setOpen,
}: {
  row: ProtocolRow;
  privacy: boolean;
  open: boolean;
  setOpen: (v: boolean) => void;
}) {
  return (
    <>
      <tr className={row.id === "navi" ? "navi-row" : ""}>
        <td>
          <span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: PROTOCOL_COLOR[row.id] }} />
          {row.name}
          {row.id === "navi" ? (
            <button type="button" className="ml-2 text-[12px] text-[var(--deep-teal)]" onClick={() => setOpen(!open)}>
              {open ? "Hide" : "Sub-products"}
            </button>
          ) : null}
        </td>
        <td className="num">
          <MetricValue metric={row.tvl_usd} privacy={privacy} kind="usd" showPill={false} />
        </td>
        <td className="num">
          <MetricValue metric={row.borrows_usd} privacy={privacy} kind="usd" showPill={false} />
        </td>
        <td className="num">
          <MetricValue metric={row.utilization_pct} privacy={privacy} kind="pctPlain" showPill={false} />
        </td>
        <td className="num">
          <MetricValue metric={row.revenue_30d_usd} privacy={privacy} kind="usd" showPill={false} />
        </td>
        <td className="num">
          <MetricValue metric={row.subsidy_usd_per_day} privacy={privacy} kind="usd" showPill={false} />
        </td>
        <td className="num">
          <MetricValue metric={row.revenue_per_1m_tvl_annualized} privacy={privacy} kind="usd" showPill={false} />
        </td>
        <td className="num">
          <MetricValue metric={row.tvl_share_pct} privacy={privacy} kind="pctPlain" showPill={false} />
        </td>
        <td className="num">
          <MetricValue metric={row.tvl_7d_pct} privacy={privacy} kind="pct" showPill={false} />
        </td>
        <td className="num" title={row.users.method ?? row.users.reason ?? row.users.label}>
          {row.users.value === null ? "—" : row.users.value.toLocaleString("en-US")}
          {row.users.badge ? (
            <div>
              <ProvenancePill
                provenance={row.users.provenance}
                title={row.users.method ?? row.users.reason ?? undefined}
                label={row.users.badge}
              />
            </div>
          ) : null}
        </td>
      </tr>
      {row.id === "navi" && open
        ? row.sub_products?.map((sp) => (
            <tr key={sp.id} className="navi-row">
              <td className="pl-8 text-[var(--ink-muted)]">{sp.name} · shown separately, not in H2H lending TVL</td>
              <td className="num">
                <MetricValue metric={sp.tvl_usd} privacy={privacy} kind="usd" showPill={false} />
              </td>
              <td colSpan={8} className="text-[12px] text-[var(--ink-muted)]">
                30d revenue{" "}
                <MetricValue metric={sp.revenue_30d_usd} privacy={privacy} kind="usd" showPill={false} />
                {" · "}DefiLlama{" "}
                <MetricValue metric={sp.source_crosscheck.defillama_tvl_usd} privacy={privacy} kind="usd" showPill={false} />
                {" · "}variance{" "}
                <MetricValue metric={sp.source_crosscheck.divergence_pct} privacy={privacy} kind="pct" showPill={false} />
              </td>
            </tr>
          ))
        : null}
    </>
  );
}

function MacroView({
  payload,
  privacy,
  timeframe,
}: {
  payload: DashboardPayload;
  privacy: boolean;
  timeframe: Timeframe;
}) {
  const macro = payload.sections.macro.data;
  const protocols = payload.sections.protocols.data ?? [];
  const days = TIMEFRAME_DAYS[timeframe];
  const cutoff = Date.now() / 1000 - days * 86400;
  const tvlSeries = (macro?.series.chain_tvl ?? []).filter((p) => p.date >= cutoff);
  const stableSeries = (macro?.series.stablecoin_supply ?? []).filter((p) => p.date >= cutoff);
  const navi = protocols.find((p) => p.id === "navi");
  const spread =
    navi?.revenue_share_pct.value !== null &&
    navi?.tvl_share_pct.value !== null &&
    navi?.revenue_share_pct.value !== undefined &&
    navi?.tvl_share_pct.value !== undefined
      ? navi.revenue_share_pct.value - navi.tvl_share_pct.value
      : null;

  const shareChart = protocols.map((p) => ({
    name: p.name,
    tvl: p.tvl_share_pct.value,
    borrow: p.borrow_share_pct.value,
    revenue: p.revenue_share_pct.value,
    spread:
      p.revenue_share_pct.value !== null && p.tvl_share_pct.value !== null
        ? p.revenue_share_pct.value - p.tvl_share_pct.value
        : null,
  }));

  return (
    <div className="flex flex-col gap-8">
      <section className="grid gap-4 md:grid-cols-2">
        <div className="card">
          <div className="micro">Sui chain TVL</div>
          <div className="mt-2">
            <MetricValue metric={macro?.chain_tvl_usd} privacy={privacy} />
          </div>
          <div className="mt-4 h-56" role="img" aria-label="Sui chain TVL chart">
            <ResponsiveContainer>
              <AreaChart data={tvlSeries.map((p) => ({ ...p, label: formatEtDate(new Date(p.date * 1000).toISOString()) }))}>
                <CartesianGrid stroke="rgba(10,23,20,0.08)" />
                <XAxis dataKey="label" hide />
                <YAxis
                  width={56}
                  tickFormatter={(v) => (privacy ? "••••" : formatUsd(Number(v)))}
                  tick={{ fontSize: 11, fontFamily: "var(--font-geist-mono)" }}
                />
                <Tooltip formatter={(v) => (privacy ? "••••" : formatUsd(Number(v)))} />
                <Area dataKey="value" stroke="#15806C" fill="rgba(13,195,164,0.18)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="card">
          <div className="micro">Stablecoin supply vs bridged stock</div>
          <p className="mt-2 text-[12px] text-[var(--ink-muted)]">
            DefiLlama Bridges API unavailable (503) — showing Wormhole + Aggregator fallback
          </p>
          <div className="mt-4 h-56" role="img" aria-label="Stablecoin supply versus bridged stock chart">
            <ResponsiveContainer>
              <LineChart data={stableSeries.map((p) => ({ ...p, bridged: macro?.series.bridged_stablecoin.find((b) => b.date === p.date)?.value }))}>
                <CartesianGrid stroke="rgba(10,23,20,0.08)" />
                <XAxis dataKey="date" hide />
                <YAxis
                  yAxisId="left"
                  width={64}
                  tickFormatter={(v) => (privacy ? "••••" : formatUsd(Number(v)))}
                  tick={{ fontSize: 11, fontFamily: "var(--font-geist-mono)" }}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  width={64}
                  tickFormatter={(v) => (privacy ? "••••" : formatUsd(Number(v)))}
                  tick={{ fontSize: 11, fontFamily: "var(--font-geist-mono)" }}
                />
                <Tooltip formatter={(v) => (privacy ? "••••" : formatUsd(Number(v)))} />
                <Legend />
                <Line yAxisId="left" dataKey="value" stroke="#15806C" dot={false} name="Stablecoin supply" />
                <Line yAxisId="right" dataKey="bridged" stroke="#0A1714" dot={false} name="Bridged stables" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="micro">TVL / borrow / revenue share · 4-protocol denominator</div>
        <div className="mt-4 h-64" role="img" aria-label="TVL borrow and revenue share chart">
          <ResponsiveContainer>
            <BarChart data={shareChart}>
              <CartesianGrid stroke="rgba(10,23,20,0.08)" />
              <XAxis dataKey="name" />
              <YAxis />
              <Tooltip formatter={(v) => (privacy ? "••••" : `${Number(v).toFixed(1)}%`)} />
              <Legend />
              <Bar dataKey="tvl" fill="#0DC3A4" name="TVL share %" />
              <Bar dataKey="borrow" fill="#0A1714" name="Borrow share %" />
              <Bar dataKey="revenue" fill="#B5A1DF" name="Revenue share %" />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="mt-3 text-[14px]">
          NAVI earns {navi?.revenue_share_pct.value?.toFixed(1) ?? "—"}% of revenue on{" "}
          {navi?.tvl_share_pct.value?.toFixed(1) ?? "—"}% of TVL → spread{" "}
          {spread === null ? "—" : `${spread >= 0 ? "+" : ""}${spread.toFixed(1)} pp`}
        </p>
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        <div className="card">
          <div className="micro">SUI spot</div>
          <MetricValue metric={macro?.sui_price_usd} privacy={privacy} kind="price" />
          <div className="num mt-2 text-[12px]">
            24h <MetricValue metric={macro?.sui_price_24h_pct} privacy={false} kind="pct" showPill={false} /> · 7d{" "}
            <MetricValue metric={macro?.sui_price_7d_pct} privacy={false} kind="pct" showPill={false} />
          </div>
        </div>
        <div className="card">
          <div className="micro">DEX volume 24h</div>
          <MetricValue metric={macro?.dex_volume_24h_usd} privacy={privacy} />
        </div>
        <div className="card">
          <div className="micro">Wormhole 7d net (Estimated)</div>
          <MetricValue metric={macro?.net_bridge_flow_7d_usd} privacy={privacy} />
          <div className="mt-2 text-[12px] text-[var(--ink-muted)]">
            Aggregator 7d volume{" "}
            <MetricValue metric={macro?.bridge_aggregator_volume_7d_usd} privacy={privacy} showPill={false} />
          </div>
        </div>
      </section>

      <section className="card table-wrap">
        <div className="micro mb-3">NAVI sub-product mix</div>
        <table aria-label="NAVI sub-product mix">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="num">TVL</th>
              <th scope="col" className="num">7d Δ</th>
              <th scope="col" className="num">30d Δ</th>
              <th scope="col" className="num">30d Revenue</th>
              <th scope="col" className="num">DefiLlama</th>
              <th scope="col" className="num">Variance</th>
            </tr>
          </thead>
          <tbody>
            {navi?.sub_products?.map((sp) => (
              <tr key={sp.id}>
                <td>{sp.name}</td>
                <td className="num">
                  <MetricValue metric={sp.tvl_usd} privacy={privacy} showPill={false} />
                </td>
                <td className="num">
                  <MetricValue metric={sp.tvl_7d_pct} privacy={false} kind="pct" showPill={false} />
                </td>
                <td className="num">
                  <MetricValue metric={sp.tvl_30d_pct} privacy={false} kind="pct" showPill={false} />
                </td>
                <td className="num">
                  <MetricValue metric={sp.revenue_30d_usd} privacy={privacy} showPill={false} />
                </td>
                <td className="num">
                  <MetricValue metric={sp.source_crosscheck.defillama_tvl_usd} privacy={privacy} showPill={false} />
                </td>
                <td className="num">
                  <MetricValue metric={sp.source_crosscheck.divergence_pct} privacy={privacy} kind="pct" showPill={false} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function SubsidyView({
  payload,
  privacy,
  now,
}: {
  payload: DashboardPayload;
  privacy: boolean;
  now: number;
}) {
  const campaigns = payload.sections.subsidies.data ?? [];
  const protocols = payload.sections.protocols.data ?? [];
  const pools = payload.sections.pools.data ?? [];
  const active = campaigns.filter(isActiveCampaign);
  const ended = campaigns.filter((c) => c.status === "ended");
  const subsidiesAvailable = payload.sections.subsidies.data !== null;
  const totalUsd = subsidiesAvailable ? sumKnown(active.map((c) => c.daily_burn_usd.value)) : null;
  const totalSui = subsidiesAvailable ? sumKnown(active.map((c) => c.daily_burn_sui.value)) : null;
  const naviUsd = subsidiesAvailable
    ? sumKnown(active.filter((c) => c.protocol_id === "navi").map((c) => c.daily_burn_usd.value))
    : null;
  const naviShare = shareOf(naviUsd, totalUsd);
  const naviNative = payload.war_room?.navi_native_daily_incentive_usd;
  const competitor = active
    .filter((c) => c.protocol_id !== "navi")
    .sort((a, b) => (a.days_remaining.value ?? 999) - (b.days_remaining.value ?? 999))[0];
  const ratios = protocols
    .map((p) => ({ id: p.id, name: p.name, ratio: p.subsidy_to_revenue_ratio.value }))
    .filter((r) => r.ratio !== null)
    .sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0));

  const split = pools
    .filter((p) => ["usdc", "usdsui", "sui", "lst", "btc"].includes(p.asset_class))
    .filter((p) => p.base_supply_apy_pct.value !== null && p.incentive_supply_apy_pct.value !== null)
    .slice(0, 20)
    .map((p) => ({
      name: `${p.protocol_id} ${p.asset_symbol}${p.pool_label.includes("wUSDC") || p.asset_symbol !== p.pool_label.split(" ").at(-1) ? ` ${p.pool_id.slice(-4)}` : ""}`,
      base: p.base_supply_apy_pct.value as number,
      incentive: p.incentive_supply_apy_pct.value as number,
      share:
        p.total_supply_apy_pct.value && p.incentive_supply_apy_pct.value !== null
          ? (p.incentive_supply_apy_pct.value / p.total_supply_apy_pct.value) * 100
          : null,
    }));

  return (
    <div className="flex flex-col gap-8">
      <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
        <div className="card">
          <div className="micro">Total active subsidies</div>
          <div className="num mt-2 text-[22px]">
            {totalUsd === null ? "—" : privacy ? "••••" : `${formatUsd(totalUsd)}/day`}
          </div>
          <div className="num text-[12px] text-[var(--ink-muted)]">
            {totalSui === null ? "—" : privacy ? "••••" : `${totalSui.toFixed(2)} SUI/day`}
          </div>
        </div>
        <div className="card">
          <div className="micro">NAVI est. native incentives</div>
          <div className="mt-2 flex flex-col items-start gap-1 text-[22px]">
            <span className="num">
              {naviNative?.value == null ? "—" : privacy ? "••••" : `${formatUsd(naviNative.value)}/day`}
            </span>
            <ProvenancePill
              provenance={naviNative?.value == null ? "unavailable" : naviNative.provenance}
              title={naviNative?.method ?? naviNative?.reason}
            />
          </div>
          <div className="mt-1 text-[12px] text-[var(--ink-muted)]">
            Σ NAVI pool supplied × incentive APY ÷ 365
          </div>
        </div>
        <div className="card">
          <div className="micro">NAVI share of Merkl subsidies</div>
          <div className="num mt-2 text-[22px]">
            {naviShare === null ? "—" : `${naviShare.toFixed(1)}%`}
          </div>
        </div>
        <div className="card">
          <div className="micro">Nearest competitor cliff</div>
          {competitor ? (
            <>
              <div className="num mt-2 text-[22px]">
                {countdownParts(competitor.end_utc, now).days}d {countdownParts(competitor.end_utc, now).hours}h
              </div>
              <div className="text-[12px] text-[var(--ink-muted)]">
                {competitor.protocol_id} · {competitor.target_pool} · {formatEt(competitor.end_utc)}
              </div>
            </>
          ) : (
            <div className="num mt-2 text-[22px]">—</div>
          )}
        </div>
        <div className="card">
          <div className="micro">Highest subsidy-to-revenue</div>
          <div className="num mt-2 text-[22px]">
            {ratios[0] ? `${ratios[0].ratio!.toFixed(1)}×` : "—"}
          </div>
          <div className="text-[12px] text-[var(--ink-muted)]">{ratios[0]?.name ?? "Unavailable"}</div>
        </div>
      </section>

      <section className="card">
        <div className="micro">Expiry cliff countdown</div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {active
            .slice()
            .sort((a, b) => (a.days_remaining.value ?? 999) - (b.days_remaining.value ?? 999))
            .map((c) => {
              const cd = countdownParts(c.end_utc, now);
              const tag = cd.days <= 14 ? "Capture window" : cd.days <= 21 ? "Prepare" : "Active";
              return (
                <div
                  key={c.campaign_id}
                  className={`rounded-lg border p-4 ${cd.days <= 14 ? "border-[var(--warning)]" : "border-[var(--hairline)]"}`}
                >
                  <div className="flex justify-between">
                    <div>
                      <div className="text-[14px]">{c.name}</div>
                      <div className="text-[12px] text-[var(--ink-muted)]">
                        {c.protocol_id} · {c.source} · {c.target_pool}
                      </div>
                    </div>
                    <div className="num text-right text-[20px]">
                      {cd.days}d {cd.hours}h
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2 text-[12px]">
                    <span className="rounded-full bg-[var(--mint-wash)] px-2 py-0.5">{tag}</span>
                    <span className="num">Ends {formatEt(c.end_utc)}</span>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 text-[12px]">
                    <div>
                      Daily burn{" "}
                      <span className="num">
                        {privacy ? "••••" : c.daily_burn_usd.value === null ? "—" : formatUsd(c.daily_burn_usd.value)}
                      </span>
                    </div>
                    <div>
                      Remaining{" "}
                      <span className="num">
                        {privacy
                          ? "••••"
                          : c.remaining_budget_sui.value === null
                            ? "—"
                            : `${c.remaining_budget_sui.value.toFixed(0)} SUI`}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
        </div>
        {ended.length ? (
          <details className="mt-4">
            <summary>Recently ended</summary>
            {ended.map((c) => (
              <div key={c.campaign_id} className="mt-2 text-[13px]">
                {c.name} · Ended
              </div>
            ))}
          </details>
        ) : null}
      </section>

      <section className="card">
        <div className="micro">Base APR vs Incentive APR</div>
        <div className="mt-4" style={{ height: Math.max(320, split.length * 28) }} role="img" aria-label="Base APR versus incentive APR chart">
          <ResponsiveContainer>
            <BarChart data={split} layout="vertical" margin={{ left: 16, right: 16 }}>
              <CartesianGrid stroke="rgba(10,23,20,0.08)" />
              <XAxis type="number" />
              <YAxis type="category" dataKey="name" width={110} interval={0} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v) => (privacy ? "••••" : `${Number(v).toFixed(2)}%`)} />
              <Legend />
              <Bar dataKey="base" stackId="a" fill="#0DC3A4" name="Base APR" />
              <Bar dataKey="incentive" stackId="a" fill="#B5A1DF" name="Incentive APR" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="card">
        <div className="micro mb-3">Fluid Merkl confirmation</div>
        <p className="text-[14px] leading-6">
          {replaySafeText(payload.war_room?.fluid_merkl.note ?? "Merkl confirmation unavailable", payload.meta.source_mode === "replay" ? "replay" : "live")}
        </p>
        <div className="mt-2 text-[12px] text-[var(--ink-muted)]">
          {payload.meta.source_mode === "replay" ? "Replay" : "Live"} budget{" "}
          <span className="num">
            {payload.war_room?.fluid_merkl.budget_sui == null
              ? "—"
              : `${payload.war_room.fluid_merkl.budget_sui.toLocaleString("en-US")} SUI`}
          </span>
          {" · "}
          End{" "}
          <span className="num">
            {payload.war_room?.fluid_merkl.end_utc ? formatEt(payload.war_room.fluid_merkl.end_utc) : "—"}
          </span>
          {payload.war_room?.fluid_merkl.mismatch ? " · mismatch flagged" : ""}
        </div>
      </section>

      <section className="card table-wrap">
        <div className="micro mb-3">Cliff timeline and estimated post-cliff APY</div>
        <table aria-label="Cliff timeline and estimated post-cliff APY">
          <thead>
            <tr>
              <th scope="col">Campaign</th>
              <th scope="col">Pool</th>
              <th scope="col">End</th>
              <th scope="col" className="num">Days left</th>
              <th scope="col" className="num">Post-cliff APY</th>
              <th scope="col" className="num">Merkl opportunity TVL</th>
              <th scope="col" className="num">Gross supplied</th>
            </tr>
          </thead>
          <tbody>
            {(payload.war_room?.cliffs ?? []).map((c) => {
              const campaign = (payload.sections.subsidies.data ?? []).find((item) => item.campaign_id === c.campaign_id);
              return (
              <tr key={c.campaign_id}>
                <td>
                  {c.name}
                  <div className="text-[11px] text-[var(--ink-muted)]">{c.protocol_id}</div>
                </td>
                <td>{c.target_pool}</td>
                <td className="num">{formatEt(c.end_utc)}</td>
                <td className="num">{c.days_remaining == null ? "—" : Math.floor(c.days_remaining)}</td>
                <td className="num" title={c.formula}>
                  {c.post_cliff_apy_pct == null ? "—" : `${c.post_cliff_apy_pct.toFixed(2)}%`}
                  <div className="text-[11px] text-[var(--ink-muted)]">Estimate</div>
                </td>
                <td className="num">
                  {privacy
                    ? "••••"
                    : campaign?.tvl_at_risk_usd.value == null
                      ? "—"
                      : formatUsd(campaign.tvl_at_risk_usd.value)}
                </td>
                <td className="num">
                  {privacy
                    ? "••••"
                    : (() => {
                        const pool = (payload.sections.pools.data ?? []).find(
                          (row) =>
                            row.protocol_id === c.protocol_id &&
                            row.asset_symbol.toUpperCase() === c.target_pool.toUpperCase(),
                        );
                        return pool?.supplied_usd.value == null ? "—" : formatUsd(pool.supplied_usd.value);
                      })()}
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-3 text-[12px] text-[var(--ink-muted)]">
          Estimated post-cliff APY = current base APY; incentive APY assumed to go to 0 after campaign end.
        </p>
      </section>

      <section className="card table-wrap">
        <div className="micro mb-3">Subsidy-to-revenue efficiency · protocol-level ratio uses 30d revenue ÷ 30</div>
        <table aria-label="Subsidy-to-revenue efficiency" className="efficiency-table">
          <thead>
            <tr>
              <th scope="col">Protocol</th>
              <th scope="col">Campaign</th>
              <th scope="col">Target</th>
              <th scope="col" className="num">Daily burn</th>
              <th scope="col">Expiry</th>
              <th scope="col" className="num">Incentive APR</th>
              <th scope="col" className="num">Incentive share</th>
              <th scope="col" className="num">Subsidy/Revenue</th>
              <th scope="col" className="num">Merkl opportunity TVL</th>
              <th scope="col" className="num">Gross supplied</th>
            </tr>
          </thead>
          <tbody>
            {campaigns.map((c) => (
              <tr key={c.campaign_id}>
                <td>{c.protocol_id}</td>
                <td className="num text-[12px]">{c.campaign_id.slice(0, 10)}…</td>
                <td>{c.target_pool}</td>
                <td className="num">
                  <MetricValue metric={c.daily_burn_usd} privacy={privacy} showPill={false} />
                </td>
                <td className="num">{formatEt(c.end_utc)}</td>
                <td className="num">
                  <MetricValue metric={c.incentive_apr_pct} privacy={false} kind="pctPlain" showPill={false} />
                </td>
                <td className="num">
                  <MetricValue metric={c.incentive_share_pct} privacy={false} kind="pctPlain" showPill={false} />
                </td>
                <td className="num">
                  <MetricValue metric={c.subsidy_to_revenue_ratio} privacy={false} kind="ratio" showPill={false} />
                </td>
                <td className="num">
                  <MetricValue metric={c.tvl_at_risk_usd} privacy={privacy} showPill={false} />
                </td>
                <td className="num">
                  {(() => {
                    const pool = (payload.sections.pools.data ?? []).find(
                      (row) =>
                        row.protocol_id === c.protocol_id &&
                        row.asset_symbol.toUpperCase() === c.target_pool.toUpperCase(),
                    );
                    return pool ? (
                      <MetricValue metric={pool.supplied_usd} privacy={privacy} showPill={false} />
                    ) : (
                      "—"
                    );
                  })()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function PoolsView({ payload, privacy }: { payload: DashboardPayload; privacy: boolean }) {
  const pools = payload.sections.pools.data ?? [];
  const [asset, setAsset] = useState<"all" | "usdc" | "usdsui" | "sui" | "lst" | "btc">("usdc");
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("asset")?.toUpperCase();
    if (!q) return;
    if (q === "USDC") setAsset("usdc");
    else if (q === "USDSUI") setAsset("usdsui");
    else if (q === "SUI") setAsset("sui");
    else if (["VSUI", "SSUI", "HASUI", "LST", "LSTS"].includes(q)) setAsset("lst");
    else if (["HBTC", "WBTC", "BTC"].includes(q)) setAsset("btc");
  }, []);
  const [sortKey, setSortKey] = useState<
    "supplied_usd" | "utilization_pct" | "total_supply_apy_pct" | "asset_symbol"
  >("supplied_usd");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [hideDust, setHideDust] = useState(true);

  const filtered = pools.filter((p) => {
    if (asset !== "all" && p.asset_class !== asset) return false;
    if (hideDust && (p.supplied_usd.value ?? 0) < 100_000 && p.supplied_usd.value !== null) return false;
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const av = sortKey === "asset_symbol" ? a.asset_symbol : a[sortKey].value;
    const bv = sortKey === "asset_symbol" ? b.asset_symbol : b[sortKey].value;
    const aUn = av === null || av === undefined;
    const bUn = bv === null || bv === undefined;
    if (aUn && bUn) return 0;
    if (aUn) return 1;
    if (bUn) return -1;
    if (typeof av === "string" && typeof bv === "string") {
      return dir === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
    }
    return dir === "asc" ? Number(av) - Number(bv) : Number(bv) - Number(av);
  });

  const protocols: ProtocolId[] = ["navi", "suilend", "fluid", "current"];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["all", "All"],
            ["usdc", "USDC"],
            ["usdsui", "USDSUI"],
            ["sui", "SUI"],
            ["lst", "LSTs"],
            ["btc", "BTC"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setAsset(id)}
            aria-label={`Filter pools by ${label}`}
            aria-pressed={asset === id}
            className={`rounded-lg px-3 py-1.5 text-[13px] ${
              asset === id ? "bg-[var(--mint-wash)] text-[var(--deep-teal)]" : "border border-[var(--hairline)]"
            }`}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setHideDust((v) => !v)}
          aria-pressed={hideDust}
          aria-label={hideDust ? "Show dust pools" : "Hide dust pools"}
          className="rounded-lg border border-[var(--hairline)] px-3 py-1.5 text-[13px]"
        >
          {hideDust ? "Show dust pools" : "Hide dust pools"}
        </button>
      </div>

      {asset !== "all" ? (
        <section className="grid gap-3 md:grid-cols-4">
          {protocols.map((id) => {
            const rows = filtered.filter((p) => p.protocol_id === id);
            if (!rows.length) {
              return (
                <div key={id} className="card">
                  <div className="micro">{id}</div>
                  <div className="mt-3 text-[14px]">No pool</div>
                </div>
              );
            }
            const supplied = sumKnown(rows.map((r) => r.supplied_usd.value));
            const borrowed = sumKnown(rows.map((r) => r.borrows_usd.value));
            const users = sumKnown(rows.map((r) => r.users.value));
            const best = rows[0];
            return (
              <div key={id} className={`card ${id === "navi" ? "bg-[var(--mint-wash)]" : ""}`}>
                <div className="micro">{id}</div>
                <div className="num mt-2 text-[20px]">
                  {supplied === null ? "—" : privacy ? "••••" : formatUsd(supplied)}
                </div>
                <div className="mt-1 text-[12px] text-[var(--ink-muted)]">Gross supplied</div>
                <div className="mt-2 text-[12px]">
                  {id === "fluid" ? "Borrowed (single-vault sample)" : "Borrowed"}{" "}
                  {borrowed === null ? "—" : privacy ? "••••" : formatUsd(borrowed)}
                </div>
                <div className="mt-1 text-[12px]">
                  Utilization{" "}
                  <MetricValue metric={best.utilization_pct} privacy={false} kind="pctPlain" />
                </div>
                <div className="mt-1 text-[12px]">
                  Base / Incentive{" "}
                  <MetricValue metric={best.base_supply_apy_pct} privacy={false} kind="pctPlain" showPill={false} />
                  {" / "}
                  <MetricValue metric={best.incentive_supply_apy_pct} privacy={false} kind="pctPlain" showPill={false} />
                </div>
                <div className="mt-1 text-[12px]">
                  Users {users === null ? "—" : users.toLocaleString("en-US")}
                  {best.users.borrowers != null ? ` · Borrowers ${best.users.borrowers.toLocaleString("en-US")}` : ""}{" "}
                  <ProvenancePill
                    provenance={users === null ? "unavailable" : best.users.provenance}
                    title={best.users.method ?? best.users.reason ?? undefined}
                    label={best.users.badge}
                  />
                </div>
              </div>
            );
          })}
        </section>
      ) : null}

      <section className="card table-wrap">
        <table aria-label="Pool liquidity">
          <thead>
            <tr>
              {(
                [
                  ["asset_symbol", "Asset / Pool"],
                  ["supplied_usd", "Gross supplied"],
                  ["utilization_pct", "Utilization"],
                  ["total_supply_apy_pct", "Total APY"],
                ] as const
              ).map(([key, label]) => (
                <th scope="col"
                  key={key}
                  className={key === "asset_symbol" ? "" : "num"}
                  aria-label={`Sort pools by ${label}`}
                  onClick={() => {
                    if (sortKey === key) setDir(dir === "asc" ? "desc" : "asc");
                    else {
                      setSortKey(key);
                      setDir("desc");
                    }
                  }}
                >
                  {label}
                </th>
              ))}
              <th scope="col" className="num">Borrowed</th>
              <th scope="col" className="num">Net available</th>
              <th scope="col" className="num">Native S/B</th>
              <th scope="col" className="num">Llama TVL</th>
              <th scope="col" className="num">TVL var</th>
              <th scope="col" className="num">Base APY</th>
              <th scope="col" className="num">Incentive APY</th>
              <th scope="col">Users</th>
              <th scope="col">Provenance</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <PoolTableRow key={row.pool_id} row={row} privacy={privacy} />
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function PoolTableRow({ row, privacy }: { row: PoolRow; privacy: boolean }) {
  const util = row.utilization_pct.value;
  return (
    <tr className={row.protocol_id === "navi" ? "navi-row" : ""}>
      <td>
        <span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: PROTOCOL_COLOR[row.protocol_id] }} />
        {row.asset_symbol}
        <div className="text-[11px] text-[var(--ink-muted)]">
          {row.pool_label}
          {row.protocol_id === "fluid" ? " · single-vault sample" : ""}
        </div>
      </td>
      <td className="num">
        <MetricValue metric={row.supplied_usd} privacy={privacy} showPill={false} />
      </td>
      <td className="num">
        <MetricValue metric={row.utilization_pct} privacy={false} kind="pctPlain" showPill={false} />
        {util !== null && util > 85 ? (
          <span className="ml-1 text-[11px] text-[var(--warning)]">bottleneck</span>
        ) : null}
      </td>
      <td className="num">
        <MetricValue metric={row.total_supply_apy_pct} privacy={false} kind="pctPlain" showPill={false} />
      </td>
      <td className="num">
        <MetricValue metric={row.borrows_usd} privacy={privacy} showPill={false} />
      </td>
      <td className="num">
        <MetricValue metric={row.net_available_usd} privacy={privacy} showPill={false} />
      </td>
      <td className="num text-[11px]">
        <MetricValue metric={row.supplied_native} privacy={privacy} kind="token" showPill={false} />
        {" / "}
        <MetricValue metric={row.borrowed_native} privacy={privacy} kind="token" showPill={false} />
      </td>
      <td className="num">
        <MetricValue metric={row.llama_tvl_usd} privacy={privacy} showPill={false} />
      </td>
      <td className="num">
        <MetricValue metric={row.tvl_variance_pct} privacy={false} kind="pct" showPill={false} />
      </td>
      <td className="num">
        <MetricValue metric={row.base_supply_apy_pct} privacy={false} kind="pctPlain" showPill={false} />
      </td>
      <td className="num">
        <MetricValue metric={row.incentive_supply_apy_pct} privacy={false} kind="pctPlain" showPill={false} />
      </td>
      <td>
        <span className="num">
          {row.users.value === null ? "—" : row.users.value.toLocaleString("en-US")}
          {row.users.borrowers != null ? ` / ${row.users.borrowers.toLocaleString("en-US")}` : ""}
        </span>
        <div>
          <ProvenancePill
            provenance={row.users.provenance}
            title={[row.users.method, row.users.reason, row.users.borrower_reason].filter(Boolean).join(" · ") || undefined}
            label={row.users.badge}
          />
        </div>
        <div className="text-[11px] text-[var(--ink-muted)]">
          {row.users.borrowers != null ? "Suppliers / borrowers" : row.users.label}
        </div>
      </td>
      <td>
        <ProvenancePill provenance={row.provenance} />
      </td>
    </tr>
  );
}

function MethodologyView({ payload }: { payload: DashboardPayload }) {
  const engine = payload.decision_engine;
  return (
    <div className="flex flex-col gap-8">
      <section className="card table-wrap">
        <div className="micro mb-3">{payload.meta.source_mode === "replay" ? "Replay" : "Live"} data adapter status</div>
        <table aria-label={`${payload.meta.source_mode === "replay" ? "Replay" : "Live"} data adapter status`}>
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col">Endpoints</th>
              <th scope="col">Status</th>
              <th scope="col" className="num">Latency</th>
              <th scope="col">Fallback</th>
              <th scope="col">Fields</th>
            </tr>
          </thead>
          <tbody>
            {payload.meta.sources.map((s) => (
              <tr key={s.key}>
                <td>{s.name}</td>
                <td className="text-[11px]">{s.endpoints.join(" · ")}</td>
                <td>
                  <ProvenancePill provenance={s.status} />
                </td>
                <td className="num">{s.latency_ms} ms</td>
                <td className="text-[12px]">{s.fallback ?? s.error ?? "—"}</td>
                <td className="text-[12px]">{s.fields.join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="mt-4 space-y-1 text-[13px] text-[var(--ink-muted)]">
          {Object.entries(payload.sections).map(([key, section]) => (
            <li key={key}>
              {key}: {section.status} · {section.latencyMs} ms · fetched {formatEt(section.fetchedAt)}
              {section.warnings?.length ? ` · ${section.warnings.join(" | ")}` : ""}
            </li>
          ))}
        </ul>
      </section>

      <section className="card table-wrap">
        <div className="micro mb-3">Decision engine · config {engine.config_version}</div>
        <table aria-label="Decision engine configuration">
          <thead>
            <tr>
              <th scope="col">Rule</th>
              <th scope="col">Input</th>
              <th scope="col" className="num">Points</th>
              <th scope="col">Provenance</th>
            </tr>
          </thead>
          <tbody>
            {engine.pillars.flatMap((p) =>
              p.sub_metrics.map((s) => (
                <tr key={s.id}>
                  <td>
                    {s.rule_id} {s.name}
                  </td>
                  <td className="num">
                    {s.input_value.value === null ? "—" : s.input_value.value.toFixed(2)}
                  </td>
                  <td className="num">
                    {s.points === null ? "—" : `${s.points} / ${s.max}`}
                  </td>
                  <td>
                    <ProvenancePill provenance={s.available ? s.input_value.provenance : "unavailable"} />
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </section>

      <section className="card text-[14px] leading-6">
        <div className="micro mb-3">Required ids and owner overrides</div>
        <p>
          The required set includes the required protocols, the core NAVI pools USDC, USDSUI, and SUI, the major
          competitor yield pool ids and on-chain reserve ids, the required coins SUI, USDC, and USDSUI, and the
          configured Volo vault ids. A required id stays required until an owner override retires it. Core NAVI pools
          cannot be retired by override. Set REQUIRED_ID_OVERRIDES to a JSON object whose values are the literal
          &quot;retired&quot;, or null with a reason string. Malformed JSON is shown here and is never ignored.
        </p>
        <p className="mt-3">
          Active overrides:{" "}
          {(payload.meta.required_id_overrides ?? []).length === 0
            ? "none"
            : (payload.meta.required_id_overrides ?? []).map((row) => `${row.id} (${row.reason})`).join(", ")}
        </p>
        <p className="mt-3">
          Override error: {payload.meta.required_id_override_error ?? "none"}
        </p>
        <p className="mt-3">
          Runtime flags: {(payload.meta.runtime_flags ?? []).length === 0 ? "none" : (payload.meta.runtime_flags ?? []).join(", ")}
        </p>
      </section>

      <section className="card text-[14px] leading-6">
        <div className="micro mb-3">Scope, utilization, and dedup</div>
        <p>
          Head-to-head TVL is lending-only for every protocol. NAVI Lending uses DefiLlama navi-lending Sui TVL.
          Volo LST, Volo Vault, and NAVI Curator are shown separately and are not added into the market-share
          denominator. Vault deposits already inside NAVI Lending cannot be identified from keyless APIs, so overlap
          is disclosed rather than silently double-counted.
        </p>
        <p className="mt-3">
          Protocol utilization from DefiLlama uses borrowed ÷ (TVL + borrowed) because DefiLlama TVL excludes
          borrowed assets. NAVI pool utilization uses native supplied and borrowed amounts. NAVI Open API
          totalSupplyAmount and borrowedAmount are always scaled by 1e9, regardless of token.decimals.
        </p>
        <p className="mt-3">
          Fluid Sui TVL and growth come from chainTvls.Sui.tvl on /protocol/fluid-lending. Current Finance yields
          project string is “current”, not “current-lending”. Fluid USDC incentive APR is joined from Merkl v4
          chainId=5. Borrow APY for competitors is Unavailable because yields.llama.fi/poolsBorrow returns HTTP 402.
        </p>
        <p className="mt-3">
          User counts: NAVI active users from Open API; NAVI per-pool figures are cumulative on-chain accounts.
          Suilend and Current unique wallets are enumerated from Sui Mainnet GraphQL by paging every Main Market
          obligation and owner cap, then joining obligation id → wallet. Per-pool suppliers and borrowers are unique
          addresses with a non-zero leg on that reserve; empty obligations are excluded. Protocol totals are unique
          wallets with at least one non-empty obligation. If two displayed pools share a symbol, they receive the
          combined unique-wallet count for that symbol. Fluid vault borrowers are unique PositionOwnerCap owners
          whose Position is not supply-only on a vault that borrows the pool asset. Fluid fToken suppliers stay
          Unavailable because most fUSDC sits in address balances, which GraphQL cannot list by holder. Scans run in
          the background about every 3 hours and cache the last good aggregate; page loads and Refresh never wait on a
          full rescan. Wallet addresses are used only in memory during the scan and are not stored in the client
          payload. Missing values render as — with an Unavailable badge.
        </p>
        <p className="mt-3">
          Suilend objects: package {`0xf95b06141ed4a174f239417323bde3f209b972f5930d8521ea38a52aff3a6ddf`}, Main Market
          {` 0x84030d26d85eaa7035084a057f2f11f701b7e2e4eda87551becbc7c97505ece1`}, types Obligation and
          ObligationOwnerCap parameterized by MAIN_POOL. Current objects: package
          {` 0xfe1d8929d13b00aaecd7642dec1c6d41cab82882a1b139efa46bf61dfd6380bf`}, MainMarket
          {` 0x41f3d76aee8b20e53f7d0d395fdc09e241e683c7bc5d0f69674b545ee42549df`}, Obligation&lt;MainMarket&gt; and
          ObligationOwnerCap. Fluid objects: lending package
          {` 0xc63078660d7e3ed001e565b8bd7e2e6eb7313ef809051165cda901621e1db842`} LendingState / FToken, vaults package
          {` 0x937156ee38d5c0a9e061dedd549867aeee88c478fad7f3213b66ca4f95906743`} VaultMarket, Position, and
          PositionOwnerCap.
        </p>
        <p className="mt-3">
          Last on-chain index: {payload.sections.users.data?.onchain_index?.status ?? "idle"}
          {payload.sections.users.data?.onchain_index?.fetched_at
            ? ` · fetched ${formatEt(payload.sections.users.data.onchain_index.fetched_at)}`
            : ""}
          {payload.sections.users.data?.onchain_index?.scan_ms != null
            ? ` · scan ${Math.round(payload.sections.users.data.onchain_index.scan_ms / 1000)}s`
            : ""}
          {payload.sections.users.data?.onchain_index?.error
            ? ` · ${payload.sections.users.data.onchain_index.error}`
            : ""}
          .
        </p>
        <p className="mt-3">
          Pool liquidity uses one basis on every row: gross supplied, borrowed, and net available = gross supplied −
          borrowed. NAVI native amounts come from Open API / 1e9. Suilend, Current, and Fluid amounts are read from
          Main Market / LendingState / VaultMarket objects, then priced with DefiLlama coin prices. DefiLlama yields
          TVL is a labelled cross-check only and is never substituted for gross supplied. Head-to-head TVL is
          lending-only for every protocol; Volo LST, Volo Vault, and Curator are shown separately. Volo Vault uses
          native Open API vault totals first, with DefiLlama as the cross-check. Competitor borrow APY remains
          Unavailable because poolsBorrow is paywalled.
        </p>
        <p className="mt-3">
          Strategy view estimates are labelled as estimates. Cost = editable daily budget × horizon days. TVL effect
          uses the on-screen elasticity assumption and is never presented as a live forecast. Share change holds
          competitor TVL flat and lets the market total grow with NAVI: new share = s(1+g) ÷ (1+s·g).
        </p>
        <p className="mt-3">
          TVL, borrow, and revenue shares use a fixed 4-protocol denominator; if any protocol&apos;s input is
          missing the share is Unavailable for every protocol rather than renormalized. NAVI estimated native
          incentives = Σ NAVI pool gross supplied USD × supply incentive APY ÷ 100 ÷ 365 over pools reporting both
          values; it is an estimate from pool rows, not a reported budget. Competitor coin prices fall back per
          coin: only rows priced with a last-good price are marked Stale. Macro charts hold the latest 120 daily
          points, so the longest timeframe is 120D.
        </p>
        <p className="mt-3">Change log: schema 2.0 · decision_engine.config_version {engine.config_version}.</p>
      </section>
    </div>
  );
}

function signed(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}`;
}

function StrategyView({ payload, privacy }: { payload: DashboardPayload; privacy: boolean }) {
  const [assumptions, setAssumptions] = useState<StrategyAssumptions>(DEFAULT_STRATEGY_ASSUMPTIONS);
  const live = payload.strategy_inputs ?? {
    navi_tvl_usd: null,
    navi_tvl_share_pct: null,
    navi_incentive_apy_pct: null,
    competitor_incentive_share_pct: null,
    nearest_cliff_days: null,
    navi_core_utilization_pct: null,
  };
  const comparison = buildStrategyComparison(live, assumptions);

  function update<K extends keyof StrategyAssumptions>(key: K, value: StrategyAssumptions[K]) {
    setAssumptions((prev) => ({ ...prev, [key]: value }));
  }

  const engine = payload.decision_engine;
  const nearestCliff = (payload.war_room?.cliffs ?? [])
    .filter((c) => c.protocol_id !== "navi")
    .slice()
    .sort((a, b) => (a.days_remaining ?? 999) - (b.days_remaining ?? 999))[0];
  const fluidUsdc = (payload.sections.pools.data ?? []).find(
    (p) => p.protocol_id === "fluid" && p.asset_symbol.toUpperCase() === "USDC",
  );

  return (
    <div className="flex flex-col gap-6">
      <section className="card">
        <div className="micro mb-3">{payload.meta.source_mode === "replay" ? "Replay" : "Live"} decision context</div>
        <div className="grid gap-4 md:grid-cols-4">
          <div>
            <div className="micro">Posture</div>
            <div className="display mt-1 text-[22px]">{POSTURE_LABEL[engine.posture] ?? engine.posture}</div>
            <div className="num text-[13px] text-[var(--ink-muted)]">
              {engine.score === null ? "—" : `${engine.score.toFixed(1)} / 100`}
            </div>
          </div>
          <div>
            <div className="micro">Nearest competitor cliff</div>
            <div className="num mt-1 text-[22px]">
              {live.nearest_cliff_days == null ? "—" : `${Math.floor(live.nearest_cliff_days)}d`}
            </div>
            <div className="text-[12px] text-[var(--ink-muted)]">
              {nearestCliff ? `${nearestCliff.protocol_id} · ${nearestCliff.target_pool}` : "No live competitor cliff"}
            </div>
          </div>
          <div>
            <div className="micro">Fluid USDC gross supplied</div>
            <div className="num mt-1 text-[22px]">
              {fluidUsdc?.supplied_usd.value == null
                ? "—"
                : privacy
                  ? "••••"
                  : formatUsd(fluidUsdc.supplied_usd.value)}
            </div>
            <div className="text-[12px] text-[var(--ink-muted)]">TVL exposed to the live Merkl campaign</div>
          </div>
          <div>
            <div className="micro">Estimated post-cliff APY</div>
            <div className="num mt-1 text-[22px]">
              {nearestCliff?.post_cliff_apy_pct == null ? "—" : `${nearestCliff.post_cliff_apy_pct.toFixed(2)}%`}
            </div>
            <div className="text-[12px] text-[var(--ink-muted)]">Estimate: incentive APY assumed to go to 0</div>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="micro mb-3">Editable assumptions · shown on screen, not hidden constants</div>
        <div className="grid gap-3 md:grid-cols-3">
          {(
            [
              ["aggressive_daily_budget_usd", "Aggressive daily budget USD"],
              ["conservative_daily_budget_usd", "Conservative daily budget USD"],
              ["aggressive_target_incentive_apy_pct", "Aggressive target incentive APY %"],
              ["conservative_target_incentive_apy_pct", "Conservative target incentive APY %"],
              ["tvl_elasticity_pct_per_incentive_pp", "TVL elasticity % per incentive pp"],
              ["horizon_days", "Horizon days"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="text-[12px]">
              {label}
              <input
                className="num mt-1 w-full rounded-lg border border-[var(--hairline)] px-3 py-2"
                type="number"
                min={0}
                step="any"
                inputMode="decimal"
                value={assumptions[key]}
                onChange={(e) => update(key, sanitizeAssumptionNumber(e.target.value))}
              />
            </label>
          ))}
        </div>
        <label className="mt-3 block text-[12px]">
          Target pools
          <input
            className="mt-1 w-full rounded-lg border border-[var(--hairline)] px-3 py-2"
            value={assumptions.target_pools.join(", ")}
            onChange={(e) =>
              update(
                "target_pools",
                e.target.value
                  .split(",")
                  .map((s) => s.trim().toUpperCase())
                  .filter(Boolean),
              )
            }
          />
        </label>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        {(payload.overallStatus !== "ok" || payload.decision_engine.confidence === "degraded" || payload.meta.served_from_last_good
          ? [comparison.conservative]
          : [comparison.aggressive, comparison.conservative]
        ).map((scenario) => (
          <div key={scenario.id} className="card">
            <div className="micro">{scenario.name}</div>
            <div className="mt-3 space-y-2 text-[13px]">
              <div>
                Daily budget <span className="num">{privacy ? "••••" : formatUsd(scenario.daily_budget_usd)}</span>
              </div>
              <div>
                Horizon cost <span className="num">{privacy ? "••••" : formatUsd(scenario.horizon_cost_usd)}</span>
              </div>
              <div>Target pools {scenario.target_pools.join(", ") || "—"}</div>
              <div>
                Target incentive APY <span className="num">{scenario.target_incentive_apy_pct.toFixed(2)}%</span>
              </div>
              <div>
                Incentive delta{" "}
                <span className="num">
                  {scenario.incentive_apy_delta_pp == null ? "—" : `${signed(scenario.incentive_apy_delta_pp)} pp`}
                </span>
              </div>
              <div>
                Estimated TVL change{" "}
                <span className="num">
                  {scenario.expected_tvl_change_pct == null ? "—" : `${signed(scenario.expected_tvl_change_pct)}%`}
                </span>
              </div>
              <div>
                Estimated TVL{" "}
                <span className="num">
                  {privacy ? "••••" : scenario.expected_tvl_usd == null ? "—" : formatUsd(scenario.expected_tvl_usd)}
                </span>
              </div>
              <div>
                Estimated share change{" "}
                <span className="num">
                  {scenario.expected_share_change_pp == null ? "—" : `${signed(scenario.expected_share_change_pp)} pp`}
                </span>
              </div>
            </div>
            <ul className="mt-3 list-disc pl-5 text-[12px] text-[var(--ink-muted)]">
              {scenario.risks.map((risk) => (
                <li key={risk}>{risk}</li>
              ))}
            </ul>
            <p className="mt-3 text-[12px] text-[var(--ink-muted)]">{scenario.formula}</p>
          </div>
        ))}
      </section>

      <section className="card">
        <div className="micro mb-2">{payload.meta.source_mode === "replay" ? "Replay" : "Live"} recommendation</div>
        <p className="text-[14px] leading-6">{comparison.recommendation}</p>
      </section>
    </div>
  );
}
