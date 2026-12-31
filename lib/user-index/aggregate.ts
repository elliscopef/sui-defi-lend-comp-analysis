import { poolKeyForSymbol } from "./symbols";
import type { OwnerCap, PositionLegs } from "./types";

export interface AggregatedPoolCounts {
  suppliers: number;
  borrowers: number;
}

export interface AggregationResult {
  unique_users: number;
  unique_suppliers: number;
  unique_borrowers: number;
  pools: Record<string, AggregatedPoolCounts>;
  matched_positions: number;
  unmatched_positions: number;
  unused_caps: number;
}

export function normalizeObjectId(id: string): string {
  let value = id.trim().toLowerCase();
  if (value.startsWith("0x")) value = value.slice(2);
  return `0x${value.padStart(64, "0")}`;
}

function addToSetMap(map: Map<string, Set<string>>, key: string, owner: string) {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(owner);
}

/**
 * Join position legs to wallet owners and count unique addresses.
 * Addresses stay inside this function; the result contains counts only.
 */
export function aggregateUniqueUsers(
  positions: PositionLegs[],
  caps: OwnerCap[],
  symbolForLeg: (leg: string) => string | null,
): AggregationResult {
  const ownerByPosition = new Map<string, string>();
  for (const cap of caps) {
    if (!cap.position_id || !cap.owner) continue;
    ownerByPosition.set(normalizeObjectId(cap.position_id), cap.owner);
  }

  const suppliersByPool = new Map<string, Set<string>>();
  const borrowersByPool = new Map<string, Set<string>>();
  const uniqueUsers = new Set<string>();
  const uniqueSuppliers = new Set<string>();
  const uniqueBorrowers = new Set<string>();
  const seenPositions = new Set<string>();
  let unmatched = 0;

  for (const position of positions) {
    const positionId = position.id ? normalizeObjectId(position.id) : "";
    if (!positionId || seenPositions.has(positionId)) continue;
    seenPositions.add(positionId);
    const owner = ownerByPosition.get(positionId);
    const hasLegs = position.supplies.length > 0 || position.borrows.length > 0;
    if (!owner) {
      if (hasLegs) unmatched += 1;
      continue;
    }

    const supplyKeys = new Set<string>();
    const borrowKeys = new Set<string>();
    for (const leg of position.supplies) {
      const symbol = symbolForLeg(leg);
      if (symbol) supplyKeys.add(poolKeyForSymbol(symbol));
    }
    for (const leg of position.borrows) {
      const symbol = symbolForLeg(leg);
      if (symbol) borrowKeys.add(poolKeyForSymbol(symbol));
    }

    if (supplyKeys.size === 0 && borrowKeys.size === 0) continue;

    uniqueUsers.add(owner);
    if (supplyKeys.size) uniqueSuppliers.add(owner);
    if (borrowKeys.size) uniqueBorrowers.add(owner);
    for (const key of supplyKeys) addToSetMap(suppliersByPool, key, owner);
    for (const key of borrowKeys) addToSetMap(borrowersByPool, key, owner);
  }

  const poolKeys = new Set([...suppliersByPool.keys(), ...borrowersByPool.keys()]);
  const pools: Record<string, AggregatedPoolCounts> = {};
  for (const key of poolKeys) {
    pools[key] = {
      suppliers: suppliersByPool.get(key)?.size ?? 0,
      borrowers: borrowersByPool.get(key)?.size ?? 0,
    };
  }

  let unusedCaps = 0;
  for (const cap of caps) {
    if (!seenPositions.has(normalizeObjectId(cap.position_id))) unusedCaps += 1;
  }

  return {
    unique_users: uniqueUsers.size,
    unique_suppliers: uniqueSuppliers.size,
    unique_borrowers: uniqueBorrowers.size,
    pools,
    matched_positions: seenPositions.size - unmatched,
    unmatched_positions: unmatched,
    unused_caps: unusedCaps,
  };
}

export function countUniqueOwners(owners: Iterable<string>): number {
  return new Set([...owners].filter(Boolean)).size;
}
