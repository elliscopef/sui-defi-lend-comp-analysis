import { ENDPOINTS } from "../endpoints";
import { fetchWithReplay, replayEnabled, replayParsed } from "../http-replay";

const PAGE_SIZE = 50;
const REQUEST_TIMEOUT_MS = 25_000;
const OVERALL_DEADLINE_MS = 45_000;
const MAX_RETRIES = 5;

export interface GraphqlOwner {
  __typename?: string;
  address?: { address?: string };
}

export interface GraphqlObjectNode {
  address: string;
  owner?: GraphqlOwner | null;
  asMoveObject?: {
    contents?: {
      type?: { repr?: string };
      json?: Record<string, unknown> | null;
    } | null;
  } | null;
}

interface ObjectsPage {
  data?: {
    objects?: {
      pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
      nodes?: GraphqlObjectNode[];
    };
  };
  errors?: Array<{ message?: string }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function ownerAddress(owner: GraphqlOwner | null | undefined): string | null {
  const kind = owner?.__typename;
  if (kind !== "AddressOwner" && kind !== "ConsensusAddressOwner") return null;
  return owner?.address?.address ?? null;
}

export async function graphqlQuery<T>(
  query: string,
  variables?: Record<string, unknown>,
  limits?: { attempts?: number; timeoutMs?: number; allowErrors?: boolean },
): Promise<T> {
  let lastError = "GraphQL request failed";
  const attempts = limits?.attempts ?? MAX_RETRIES;
  const timeoutMs = limits?.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const deadline = Date.now() + (limits?.timeoutMs ?? OVERALL_DEADLINE_MS);
  for (let attempt = 0; attempt < attempts; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      lastError = "GraphQL overall deadline exceeded";
      break;
    }
    try {
      const request = {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "NAVI-Intel/1.0 (private executive dashboard)",
        },
        body: JSON.stringify({ query, variables }),
        cache: "no-store" as const,
        signal: AbortSignal.timeout(Math.min(timeoutMs, remaining)),
      };
      let status = 200;
      let json: T & { errors?: Array<{ message?: string }>; data?: unknown };
      if (replayEnabled()) {
        const recorded = await replayParsed(ENDPOINTS.suiGraphql, request);
        status = recorded.status;
        json = recorded.data as T & { errors?: Array<{ message?: string }>; data?: unknown };
      } else {
        const res = await fetchWithReplay(ENDPOINTS.suiGraphql, request);
        status = res.status;
        if (res.status === 429 || res.status >= 500) {
          lastError = `HTTP ${res.status}`;
          if (attempt + 1 < attempts) await sleep(400 * 2 ** attempt);
          continue;
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} ${res.statusText}`.trim());
        }
        json = (await res.json()) as T & { errors?: Array<{ message?: string }>; data?: unknown };
      }
      if (status === 429 || status >= 500) {
        lastError = `HTTP ${status}`;
        if (attempt + 1 < attempts) await sleep(400 * 2 ** attempt);
        continue;
      }
      if (status < 200 || status >= 300) {
        throw new Error(`HTTP ${status}`);
      }
      if (!json || typeof json !== "object" || json.data === null || typeof json.data !== "object") {
        lastError = "GraphQL response malformed";
        if (attempt + 1 < attempts) await sleep(300 * 2 ** attempt);
        continue;
      }
      if (json.errors?.length && !limits?.allowErrors) {
        lastError = json.errors.map((e) => e.message ?? "GraphQL error").join("; ");
        if (attempt + 1 < attempts) await sleep(300 * 2 ** attempt);
        continue;
      }
      return json;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt + 1 < attempts) await sleep(300 * 2 ** attempt);
    }
  }
  throw new Error(lastError);
}

const OBJECTS_QUERY = `
query ObjectsByType($type: String!, $after: String) {
  objects(first: ${PAGE_SIZE}, after: $after, filter: { type: $type }) {
    pageInfo { hasNextPage endCursor }
    nodes {
      address
      owner {
        __typename
        ... on AddressOwner { address { address } }
        ... on ConsensusAddressOwner { address { address } }
        ... on ObjectOwner { address { address } }
      }
      asMoveObject { contents { type { repr } json } }
    }
  }
}`;

export async function paginateObjectsByType(
  type: string,
  onPage: (nodes: GraphqlObjectNode[]) => void,
): Promise<{ pages: number; objects: number; complete: boolean }> {
  let after: string | null = null;
  let pages = 0;
  let objects = 0;
  for (;;) {
    const payload: ObjectsPage = await graphqlQuery<ObjectsPage>(OBJECTS_QUERY, { type, after });
    const conn = payload.data?.objects;
    if (!conn) throw new Error(`GraphQL objects page missing for type scan`);
    const nodes = conn.nodes ?? [];
    onPage(nodes);
    pages += 1;
    objects += nodes.length;
    if (!conn.pageInfo?.hasNextPage) {
      return { pages, objects, complete: true };
    }
    const cursor = conn.pageInfo.endCursor;
    if (!cursor) throw new Error("GraphQL pagination cursor missing");
    after = cursor;
  }
}

export async function fetchObjectJson(address: string): Promise<{
  type: string | null;
  json: Record<string, unknown> | null;
}> {
  const payload = await graphqlQuery<{
    data?: {
      object?: {
        asMoveObject?: { contents?: { type?: { repr?: string }; json?: Record<string, unknown> } };
      } | null;
    };
  }>(
    `query($address: String!) {
      object(address: $address) {
        asMoveObject { contents { type { repr } json } }
      }
    }`,
    { address },
  );
  const contents = payload.data?.object?.asMoveObject?.contents;
  return {
    type: contents?.type?.repr ?? null,
    json: contents?.json ?? null,
  };
}

export async function fetchCoinSymbol(coinType: string): Promise<string | null> {
  try {
    const payload = await graphqlQuery<{
      data?: { coinMetadata?: { symbol?: string | null } | null };
    }>(
      `query($coinType: String!) { coinMetadata(coinType: $coinType) { symbol } }`,
      { coinType },
    );
    return payload.data?.coinMetadata?.symbol ?? null;
  } catch {
    return null;
  }
}
