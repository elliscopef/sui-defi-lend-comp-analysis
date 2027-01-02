import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/user-index/graphql", () => ({
  fetchCoinSymbol: vi.fn(async () => null),
}));

import { buildSymbolLookup } from "../lib/user-index/scan";

describe("user-index symbol resolution", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns null when metadata is missing instead of deriving a symbol from the coin type", async () => {
    const lookup = await buildSymbolLookup(["0x2::sui::SUI"]);
    expect(lookup("0x2::sui::SUI")).toBeNull();
  });
});
