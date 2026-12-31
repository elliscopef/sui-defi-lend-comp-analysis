import type { ProtocolId } from "../types";

export type IndexedProtocolId = Extract<ProtocolId, "suilend" | "fluid" | "current">;

export type ScanCoverage = "complete" | "partial" | "unavailable" | "scanning";

export interface PoolUserAggregate {
  pool_key: string;
  symbol: string;
  suppliers: number | null;
  borrowers: number | null;
  supplier_coverage: ScanCoverage;
  borrower_coverage: ScanCoverage;
  supplier_reason: string | null;
  borrower_reason: string | null;
}

export interface ProtocolUserAggregate {
  protocol_id: IndexedProtocolId;
  unique_users: number | null;
  unique_suppliers: number | null;
  unique_borrowers: number | null;
  coverage: ScanCoverage;
  reason: string | null;
  method: string;
  objects_scanned: number;
  obligations_or_positions: number;
  unmatched_positions: number;
  scan_ms: number;
  fetched_at: string | null;
}

export interface UserIndexSnapshot {
  status: "idle" | "scanning" | "ready" | "error";
  started_at: string | null;
  fetched_at: string | null;
  scan_ms: number | null;
  error: string | null;
  protocols: Record<IndexedProtocolId, ProtocolUserAggregate>;
  pools: Record<IndexedProtocolId, Record<string, PoolUserAggregate>>;
}

export interface PositionLegs {
  id: string;
  supplies: string[];
  borrows: string[];
}

export interface OwnerCap {
  position_id: string;
  owner: string;
}
