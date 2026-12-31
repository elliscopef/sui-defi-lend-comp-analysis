import { aggregateUniqueUsers } from "./aggregate";
import {
  fetchCoinSymbol,
  fetchObjectJson,
  ownerAddress,
  paginateObjectsByType,
  type GraphqlObjectNode,
} from "./graphql";
import { normalizeCoinType, normalizeSymbol, poolKeyForSymbol, symbolFromCoinType } from "./symbols";
import type {
  IndexedProtocolId,
  OwnerCap,
  PoolUserAggregate,
  PositionLegs,
  ProtocolUserAggregate,
  ScanCoverage,
  UserIndexSnapshot,
} from "./types";

export const SUILEND_PACKAGE = "0xf95b06141ed4a174f239417323bde3f209b972f5930d8521ea38a52aff3a6ddf";
export const SUILEND_MAIN_MARKET = "0x84030d26d85eaa7035084a057f2f11f701b7e2e4eda87551becbc7c97505ece1";
export const SUILEND_OBLIGATION = `${SUILEND_PACKAGE}::obligation::Obligation<${SUILEND_PACKAGE}::suilend::MAIN_POOL>`;
export const SUILEND_CAP = `${SUILEND_PACKAGE}::lending_market::ObligationOwnerCap<${SUILEND_PACKAGE}::suilend::MAIN_POOL>`;

export const CURRENT_PACKAGE = "0xfe1d8929d13b00aaecd7642dec1c6d41cab82882a1b139efa46bf61dfd6380bf";
export const CURRENT_MAIN_MARKET = "0x41f3d76aee8b20e53f7d0d395fdc09e241e683c7bc5d0f69674b545ee42549df";
export const CURRENT_OBLIGATION = `${CURRENT_PACKAGE}::obligation::Obligation<${CURRENT_PACKAGE}::market_type::MainMarket>`;
export const CURRENT_CAP = `${CURRENT_PACKAGE}::obligation::ObligationOwnerCap`;

export const FLUID_LENDING_PACKAGE = "0xc63078660d7e3ed001e565b8bd7e2e6eb7313ef809051165cda901621e1db842";
export const FLUID_VAULTS_PACKAGE = "0x937156ee38d5c0a9e061dedd549867aeee88c478fad7f3213b66ca4f95906743";
export const FLUID_LENDING_STATE = `${FLUID_LENDING_PACKAGE}::lending_state::LendingState`;
export const FLUID_POSITION = `${FLUID_VAULTS_PACKAGE}::position::Position`;
export const FLUID_CAP = `${FLUID_VAULTS_PACKAGE}::position::PositionOwnerCap`;
export const FLUID_VAULT_MARKET = `${FLUID_VAULTS_PACKAGE}::vault_market::VaultMarket`;

const FLUID_SUPPLY_GAP =
  "Sui GraphQL cannot list holders of address balances. Fluid fToken supply sits mostly in address balances rather than Coin objects, so unique suppliers cannot be fully enumerated.";

function emptyProtocol(protocol_id: IndexedProtocolId, reason: string): ProtocolUserAggregate {
  return {
    protocol_id,
    unique_users: null,
    unique_suppliers: null,
    unique_borrowers: null,
    coverage: "unavailable",
    reason,
    method: "",
    objects_scanned: 0,
    obligations_or_positions: 0,
    unmatched_positions: 0,
    scan_ms: 0,
    fetched_at: null,
  };
}

export function emptyUserIndexSnapshot(reason = "On-chain user index has not finished"): UserIndexSnapshot {
  return {
    status: "idle",
    started_at: null,
    fetched_at: null,
    scan_ms: null,
    error: null,
    protocols: {
      suilend: emptyProtocol("suilend", reason),
      fluid: emptyProtocol("fluid", reason),
      current: emptyProtocol("current", reason),
    },
    pools: { suilend: {}, fluid: {}, current: {} },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringField(obj: Record<string, unknown> | null, key: string): string | null {
  const value = obj?.[key];
  return typeof value === "string" && value ? value : null;
}

function keysContents(value: unknown): string[] {
  const rec = asRecord(value);
  const keys = asRecord(rec?.keys);
  return asArray(keys?.contents).filter((item): item is string => typeof item === "string");
}

async function buildSymbolLookup(coinTypes: string[]): Promise<(leg: string) => string | null> {
  const unique = [...new Set(coinTypes.map((c) => normalizeCoinType(c)).filter((c): c is string => Boolean(c)))];
  const symbols = new Map<string, string>();
  for (const coinType of unique) {
    const meta = await fetchCoinSymbol(coinType);
    const symbol = normalizeSymbol(meta) ?? normalizeSymbol(symbolFromCoinType(coinType));
    if (symbol) symbols.set(coinType, symbol);
  }
  return (leg: string) => {
    const normalized = normalizeCoinType(leg);
    if (normalized && symbols.has(normalized)) return symbols.get(normalized) ?? null;
    return normalizeSymbol(symbolFromCoinType(leg));
  };
}

function suilendLegs(node: GraphqlObjectNode): PositionLegs | null {
  const json = node.asMoveObject?.contents?.json ?? null;
  const id = stringField(json, "id") ?? node.address;
  const supplies = asArray(json?.deposits)
    .map((row) => stringField(asRecord(row), "coin_type"))
    .filter((v): v is string => Boolean(v));
  const borrows = asArray(json?.borrows)
    .map((row) => stringField(asRecord(row), "coin_type"))
    .filter((v): v is string => Boolean(v));
  return { id, supplies, borrows };
}

function currentLegs(node: GraphqlObjectNode): PositionLegs | null {
  const json = node.asMoveObject?.contents?.json ?? null;
  const marketId = stringField(json, "lending_market_id");
  if (marketId && marketId !== CURRENT_MAIN_MARKET) return null;
  const id = stringField(json, "id") ?? node.address;
  const ctokens = asRecord(json?.ctokens);
  const coinTypes = asRecord(ctokens?.coin_types);
  const supplies = keysContents(coinTypes?.table ?? coinTypes);
  const borrows = keysContents(json?.debts);
  return { id, supplies, borrows };
}

function capFromNode(node: GraphqlObjectNode, marketId?: string): OwnerCap | null {
  const owner = ownerAddress(node.owner);
  const json = node.asMoveObject?.contents?.json ?? null;
  const position_id = stringField(json, "obligation_id") ?? stringField(json, "id") ?? node.address;
  if (!owner || !position_id) return null;
  if (marketId) {
    const capMarket = stringField(json, "market_id");
    if (capMarket && capMarket.toLowerCase() !== marketId.toLowerCase()) return null;
  }
  return { position_id, owner };
}

function poolsFromAggregation(
  protocol: IndexedProtocolId,
  pools: Record<string, { suppliers: number; borrowers: number }>,
  supplierCoverage: ScanCoverage,
  borrowerCoverage: ScanCoverage,
  supplierReason: string | null,
  borrowerReason: string | null,
): Record<string, PoolUserAggregate> {
  const out: Record<string, PoolUserAggregate> = {};
  for (const [key, counts] of Object.entries(pools)) {
    out[key] = {
      pool_key: key,
      symbol: key,
      suppliers: supplierCoverage === "unavailable" ? null : counts.suppliers,
      borrowers: borrowerCoverage === "unavailable" ? null : counts.borrowers,
      supplier_coverage: supplierCoverage,
      borrower_coverage: borrowerCoverage,
      supplier_reason: supplierReason,
      borrower_reason: borrowerReason,
    };
  }
  void protocol;
  return out;
}

async function loadReserveCoinTypes(protocol: IndexedProtocolId): Promise<string[]> {
  if (protocol === "suilend") {
    const market = await fetchObjectJson(SUILEND_MAIN_MARKET);
    const reserves = Array.isArray(market.json?.reserves) ? market.json.reserves : [];
    return reserves
      .map((row) => {
        const rec = asRecord(row);
        const coin = rec?.coin_type;
        if (typeof coin === "string") return coin;
        const named = asRecord(coin);
        return typeof named?.name === "string" ? named.name : null;
      })
      .filter((v): v is string => Boolean(v));
  }
  if (protocol === "current") {
    const market = await fetchObjectJson(CURRENT_MAIN_MARKET);
    const assets = asRecord(market.json?.assets);
    return keysContents(assets?.table ?? assets);
  }
  return [];
}

async function scanObligationProtocol(opts: {
  protocol: IndexedProtocolId;
  obligationType: string;
  capType: string;
  marketId?: string;
  parseLegs: (node: GraphqlObjectNode) => PositionLegs | null;
  method: string;
}): Promise<{ protocol: ProtocolUserAggregate; pools: Record<string, PoolUserAggregate> }> {
  const started = Date.now();
  const positions: PositionLegs[] = [];
  const caps: OwnerCap[] = [];
  const coinTypes: string[] = [];

  const [obligationScan, capScan] = await Promise.all([
    paginateObjectsByType(opts.obligationType, (nodes) => {
      for (const node of nodes) {
        const legs = opts.parseLegs(node);
        if (!legs) continue;
        positions.push(legs);
        coinTypes.push(...legs.supplies, ...legs.borrows);
      }
    }),
    paginateObjectsByType(opts.capType, (nodes) => {
      for (const node of nodes) {
        const cap = capFromNode(node, opts.marketId);
        if (cap) caps.push(cap);
      }
    }),
  ]);

  const reserveTypes = await loadReserveCoinTypes(opts.protocol);
  const symbolForLeg = await buildSymbolLookup([...coinTypes, ...reserveTypes]);
  const aggregated = aggregateUniqueUsers(positions, caps, symbolForLeg);
  for (const coinType of reserveTypes) {
    const symbol = symbolForLeg(coinType);
    if (!symbol) continue;
    const key = poolKeyForSymbol(symbol);
    if (!aggregated.pools[key]) aggregated.pools[key] = { suppliers: 0, borrowers: 0 };
  }
  const unmatched = aggregated.unmatched_positions;
  const coverage: ScanCoverage =
    obligationScan.complete && capScan.complete && unmatched === 0 ? "complete" : "partial";
  const reason =
    coverage === "complete"
      ? null
      : `Partial: ${unmatched} non-empty positions had no wallet-owned owner cap in the live object set`;
  const fetched_at = new Date().toISOString();
  const scan_ms = Date.now() - started;

  return {
    protocol: {
      protocol_id: opts.protocol,
      unique_users: aggregated.unique_users,
      unique_suppliers: aggregated.unique_suppliers,
      unique_borrowers: aggregated.unique_borrowers,
      coverage,
      reason,
      method: opts.method,
      objects_scanned: obligationScan.objects + capScan.objects,
      obligations_or_positions: positions.length,
      unmatched_positions: unmatched,
      scan_ms,
      fetched_at,
    },
    pools: poolsFromAggregation(
      opts.protocol,
      aggregated.pools,
      coverage,
      coverage,
      reason,
      reason,
    ),
  };
}

function parseTypeArgs(typeRepr: string | null): string[] {
  if (!typeRepr) return [];
  const start = typeRepr.indexOf("<");
  const end = typeRepr.lastIndexOf(">");
  if (start < 0 || end < start) return [];
  const inner = typeRepr.slice(start + 1, end);
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of inner) {
    if (ch === "<") depth += 1;
    if (ch === ">") depth -= 1;
    if (ch === "," && depth === 0) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

async function scanFluid(): Promise<{
  protocol: ProtocolUserAggregate;
  pools: Record<string, PoolUserAggregate>;
}> {
  const started = Date.now();
  const vaults = new Map<string, { supply: string | null; borrow: string | null }>();
  await paginateObjectsByType(FLUID_VAULT_MARKET, (nodes) => {
    for (const node of nodes) {
      const type = node.asMoveObject?.contents?.type?.repr ?? null;
      const args = parseTypeArgs(type);
      vaults.set(node.address, {
        supply: args[0] ? normalizeCoinType(args[0]) : null,
        borrow: args[1] ? normalizeCoinType(args[1]) : null,
      });
    }
  });

  const lendingSymbols = new Map<string, string>();
  await paginateObjectsByType(FLUID_LENDING_STATE, (nodes) => {
    for (const node of nodes) {
      const args = parseTypeArgs(node.asMoveObject?.contents?.type?.repr ?? null);
      const coin = args[0] ? normalizeCoinType(args[0]) : null;
      if (!coin) continue;
      const symbol = normalizeSymbol(symbolFromCoinType(coin));
      if (symbol) lendingSymbols.set(poolKeyForSymbol(symbol), coin);
    }
  });

  const coinTypes = [
    ...lendingSymbols.values(),
    ...[...vaults.values()].flatMap((v) => [v.supply, v.borrow].filter((x): x is string => Boolean(x))),
  ];
  const symbolForLeg = await buildSymbolLookup(coinTypes);

  const caps: OwnerCap[] = [];
  const ownersByVault = new Map<string, Set<string>>();
  const capScan = await paginateObjectsByType(FLUID_CAP, (nodes) => {
    for (const node of nodes) {
      const owner = ownerAddress(node.owner);
      const json = node.asMoveObject?.contents?.json ?? null;
      if (!owner) continue;
      caps.push({ position_id: node.address, owner });
      const vaultId = stringField(json, "vault_id");
      if (vaultId) {
        const set = ownersByVault.get(vaultId) ?? new Set<string>();
        set.add(owner);
        ownersByVault.set(vaultId, set);
      }
    }
  });

  const ownerByCap = new Map(caps.map((c) => [c.position_id, c.owner]));
  const borrowersByPool = new Map<string, Set<string>>();
  const suppliersByPool = new Map<string, Set<string>>();
  const uniqueBorrowers = new Set<string>();
  const uniqueVaultUsers = new Set<string>();
  let unmatched = 0;
  let positions = 0;

  const positionScan = await paginateObjectsByType(FLUID_POSITION, (nodes) => {
    for (const node of nodes) {
      positions += 1;
      const json = node.asMoveObject?.contents?.json ?? null;
      const capId = stringField(json, "position_mint");
      const vaultAddr = stringField(json, "vault_id");
      const owner = capId ? ownerByCap.get(capId) : undefined;
      if (!owner) {
        unmatched += 1;
        continue;
      }
      uniqueVaultUsers.add(owner);
      const vault = vaultAddr ? vaults.get(vaultAddr) : undefined;
      const supplyAmount = Number(json?.supply_amount ?? 0);
      const supplyOnly = json?.is_supply_only_position === true;
      if (vault?.supply && supplyAmount > 0) {
        const symbol = symbolForLeg(vault.supply);
        if (symbol) {
          const key = poolKeyForSymbol(symbol);
          const set = suppliersByPool.get(key) ?? new Set<string>();
          set.add(owner);
          suppliersByPool.set(key, set);
        }
      }
      if (vault?.borrow && !supplyOnly) {
        const symbol = symbolForLeg(vault.borrow);
        if (symbol) {
          const key = poolKeyForSymbol(symbol);
          const set = borrowersByPool.get(key) ?? new Set<string>();
          set.add(owner);
          borrowersByPool.set(key, set);
          uniqueBorrowers.add(owner);
        }
      }
    }
  });

  const pools: Record<string, PoolUserAggregate> = {};
  const poolKeys = new Set([
    ...lendingSymbols.keys(),
    ...borrowersByPool.keys(),
    ...suppliersByPool.keys(),
  ]);
  for (const key of poolKeys) {
    const borrowers = borrowersByPool.get(key)?.size ?? 0;
    pools[key] = {
      pool_key: key,
      symbol: key,
      suppliers: null,
      borrowers,
      supplier_coverage: "unavailable",
      borrower_coverage: unmatched === 0 && positionScan.complete && capScan.complete ? "complete" : "partial",
      supplier_reason: FLUID_SUPPLY_GAP,
      borrower_reason:
        unmatched === 0 ? null : `${unmatched} Fluid positions missing an owner cap`,
    };
  }

  const fetched_at = new Date().toISOString();
  return {
    protocol: {
      protocol_id: "fluid",
      unique_users: uniqueVaultUsers.size,
      unique_suppliers: null,
      unique_borrowers: uniqueBorrowers.size,
      coverage: "partial",
      reason: FLUID_SUPPLY_GAP,
      method:
        "Fluid vault PositionOwnerCap owners joined to Position objects; fToken suppliers left Unavailable because address-balance holders are not enumerable via GraphQL",
      objects_scanned: capScan.objects + positionScan.objects,
      obligations_or_positions: positions,
      unmatched_positions: unmatched,
      scan_ms: Date.now() - started,
      fetched_at,
    },
    pools,
  };
}

export async function runUserIndexScan(): Promise<UserIndexSnapshot> {
  const started = Date.now();
  const started_at = new Date(started).toISOString();
  const snapshot = emptyUserIndexSnapshot("Scan in progress");
  snapshot.status = "scanning";
  snapshot.started_at = started_at;

  const errors: string[] = [];

  const suilendPromise = scanObligationProtocol({
    protocol: "suilend",
    obligationType: SUILEND_OBLIGATION,
    capType: SUILEND_CAP,
    parseLegs: suilendLegs,
    method:
      "Suilend Main Market Obligation deposits/borrows joined to ObligationOwnerCap owners; unique wallets, empty obligations excluded",
  }).catch((err: unknown) => {
    errors.push(`Suilend: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });

  const currentPromise = scanObligationProtocol({
    protocol: "current",
    obligationType: CURRENT_OBLIGATION,
    capType: CURRENT_CAP,
    marketId: CURRENT_MAIN_MARKET,
    parseLegs: currentLegs,
    method:
      "Current MainMarket Obligation cToken/debt key lists joined to ObligationOwnerCap owners; unique wallets, empty obligations excluded",
  }).catch((err: unknown) => {
    errors.push(`Current: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });

  const fluidPromise = scanFluid().catch((err: unknown) => {
    errors.push(`Fluid: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });

  const [suilend, current, fluid] = await Promise.all([suilendPromise, currentPromise, fluidPromise]);

  if (suilend) {
    snapshot.protocols.suilend = suilend.protocol;
    snapshot.pools.suilend = suilend.pools;
  } else {
    snapshot.protocols.suilend = emptyProtocol("suilend", errors.find((e) => e.startsWith("Suilend:")) ?? "Suilend scan failed");
  }
  if (current) {
    snapshot.protocols.current = current.protocol;
    snapshot.pools.current = current.pools;
  } else {
    snapshot.protocols.current = emptyProtocol("current", errors.find((e) => e.startsWith("Current:")) ?? "Current scan failed");
  }
  if (fluid) {
    snapshot.protocols.fluid = fluid.protocol;
    snapshot.pools.fluid = fluid.pools;
  } else {
    snapshot.protocols.fluid = emptyProtocol("fluid", errors.find((e) => e.startsWith("Fluid:")) ?? "Fluid scan failed");
  }

  snapshot.scan_ms = Date.now() - started;
  snapshot.fetched_at = new Date().toISOString();
  snapshot.error = errors.length ? errors.join(" | ") : null;
  snapshot.status = errors.length === 3 ? "error" : "ready";
  return snapshot;
}

export function lookupPoolUsers(
  snapshot: UserIndexSnapshot | null,
  protocol: IndexedProtocolId,
  symbol: string,
): PoolUserAggregate | null {
  if (!snapshot) return null;
  const key = poolKeyForSymbol(symbol);
  return snapshot.pools[protocol][key] ?? null;
}

export { fetchObjectJson };
