import { describe, expect, it } from "vitest";
import { aggregateUniqueUsers } from "../lib/user-index/aggregate";
import { normalizeCoinType, normalizeSymbol, poolKeyForSymbol } from "../lib/user-index/symbols";

const symbolForLeg = (leg: string) => {
  if (leg.includes("USDC")) return "USDC";
  if (leg.includes("SUI") && !leg.includes("USDSUI")) return "SUI";
  if (leg.includes("USDSUI")) return "USDSUI";
  return null;
};

describe("on-chain user aggregation", () => {
  it("dedupes the same wallet across multiple obligations in one pool", () => {
    const result = aggregateUniqueUsers(
      [
        { id: "ob-1", supplies: ["pkg::usdc::USDC"], borrows: [] },
        { id: "ob-2", supplies: ["pkg::usdc::USDC"], borrows: ["pkg::sui::SUI"] },
      ],
      [
        { position_id: "ob-1", owner: "0xaaa" },
        { position_id: "ob-2", owner: "0xaaa" },
      ],
      symbolForLeg,
    );
    expect(result.unique_users).toBe(1);
    expect(result.unique_suppliers).toBe(1);
    expect(result.unique_borrowers).toBe(1);
    expect(result.pools.USDC).toEqual({ suppliers: 1, borrowers: 0 });
    expect(result.pools.SUI).toEqual({ suppliers: 0, borrowers: 1 });
  });

  it("counts distinct wallets separately for supply and borrow", () => {
    const result = aggregateUniqueUsers(
      [
        { id: "ob-1", supplies: ["pkg::usdc::USDC"], borrows: [] },
        { id: "ob-2", supplies: ["pkg::usdc::USDC"], borrows: ["pkg::usdc::USDC"] },
        { id: "ob-3", supplies: [], borrows: ["pkg::usdc::USDC"] },
      ],
      [
        { position_id: "ob-1", owner: "0xaaa" },
        { position_id: "ob-2", owner: "0xbbb" },
        { position_id: "ob-3", owner: "0xccc" },
      ],
      symbolForLeg,
    );
    expect(result.pools.USDC).toEqual({ suppliers: 2, borrowers: 2 });
    expect(result.unique_users).toBe(3);
    expect(result.unique_suppliers).toBe(2);
    expect(result.unique_borrowers).toBe(2);
  });

  it("ignores empty obligations and positions without an owner cap", () => {
    const result = aggregateUniqueUsers(
      [
        { id: "empty", supplies: [], borrows: [] },
        { id: "orphan", supplies: ["pkg::usdc::USDC"], borrows: [] },
        { id: "ok", supplies: ["pkg::usdsui::USDSUI"], borrows: [] },
      ],
      [{ position_id: "ok", owner: "0xddd" }],
      symbolForLeg,
    );
    expect(result.unique_users).toBe(1);
    expect(result.unmatched_positions).toBe(1);
    expect(result.pools.USDSUI).toEqual({ suppliers: 1, borrowers: 0 });
    expect(result.pools.USDC).toBeUndefined();
  });

  it("joins obligation ids even when 0x padding differs", () => {
    const result = aggregateUniqueUsers(
      [{ id: "0xabc", supplies: ["pkg::usdc::USDC"], borrows: [] }],
      [{ position_id: "abc", owner: "0xaaa" }],
      symbolForLeg,
    );
    expect(result.unique_users).toBe(1);
    expect(result.unmatched_positions).toBe(0);
  });

  it("does not treat empty unmatched obligations as coverage gaps", () => {
    const result = aggregateUniqueUsers(
      [
        { id: "empty", supplies: [], borrows: [] },
        { id: "ok", supplies: ["pkg::usdc::USDC"], borrows: [] },
      ],
      [{ position_id: "ok", owner: "0xaaa" }],
      symbolForLeg,
    );
    expect(result.unmatched_positions).toBe(0);
    expect(result.unique_users).toBe(1);
  });

  it("does not double-count a repeated position id", () => {
    const result = aggregateUniqueUsers(
      [
        { id: "ob-1", supplies: ["pkg::usdc::USDC"], borrows: [] },
        { id: "ob-1", supplies: ["pkg::usdc::USDC"], borrows: [] },
      ],
      [{ position_id: "ob-1", owner: "0xaaa" }],
      symbolForLeg,
    );
    expect(result.unique_users).toBe(1);
    expect(result.pools.USDC.suppliers).toBe(1);
  });
});

describe("coin type and symbol normalization", () => {
  it("normalizes coin types with or without 0x padding", () => {
    expect(normalizeCoinType("0x2::sui::SUI")).toBe("0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI");
    expect(normalizeCoinType("0x2::sui::SUI")).not.toBe(normalizeCoinType("0x2::sui::sui"));
    expect(
      normalizeCoinType("0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI"),
    ).toBe("0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI");
    expect(normalizeCoinType("vector<u8>")).toBe("vector<u8>");
    expect(normalizeCoinType("u64")).toBe("u64");
  });

  it("maps metadata aliases onto dashboard pool symbols", () => {
    expect(normalizeSymbol("hBTC")).toBe("HBTC");
    expect(normalizeSymbol("sSUI")).toBe("SSUI");
    expect(normalizeSymbol("vSUI")).toBe("VSUI");
    expect(poolKeyForSymbol("usdc")).toBe("USDC");
  });
});
