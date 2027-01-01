/** Core NAVI GraphQL pool ids for SUI, USDC, and USDSUI. */
export const REQUIRED_GRAPHQL_POOL_IDS = ["0", "10", "34"] as const;

/**
 * Competitor yield pool ids from the 2027-01-01 capture.
 * Includes every SUI, USDC, USDSUI, and SSUI pool, plus every other pool at or above $1M TVL.
 */
export const REQUIRED_YIELD_POOL_IDS = [
  "f53a6810-5974-484b-8504-44041006c67e",
  "e72e7651-926e-5d70-a237-4856fafb2ef3",
  "b76828a9-a0f4-4909-b6fe-03d1bf74f599",
  "3bbe0b8f-839c-5aa5-bba0-90cf28e005d4",
  "a0860ad8-ba2a-4ff8-8a13-348788864f23",
  "e6ba2561-b55b-4d96-ac68-e63f2c52959d",
  "1438fc47-2b15-47ac-8514-1ae7b7246cac",
  "7195de07-f61c-4ca7-9070-28136f6daf59",
  "35410fb0-63ab-5b79-8c9d-80e86bdd6ff2",
  "76d28c2f-4822-5bfa-8105-e17549b2c596",
  "06a2d4bf-45bd-5f16-b33c-5ee55121eacc",
  "5db80807-b602-5bc5-a7db-c3829c3f2378",
  "fdec1346-4ce9-5809-8846-75a3eaf6f8b6",
  "527a6a68-caf9-5fbe-a922-fd9c94f3b986",
  "f57bcee2-9eac-565b-a9a9-88c15e040196",
  "64d1c309-86a0-5240-aece-6d792f3ef2ed",
  "0566bf2f-6659-5263-b0b7-8d7df200ab8b",
  "2553b402-0674-54f0-ba31-064613f9613e",
  "44bc96c2-fad5-5212-bfac-87568220d9f4",
  "90606eae-bafa-5f18-b4a8-f15bdd5d20a3",
  "ffd5fc4e-a087-57f7-a4f9-735048ea7f9d",
  "0b8a3464-9880-57f9-9ba4-6573f254be1d",
  "5ace5e93-9d9d-5e9f-9aa5-281f58d674f3",
  "2a02b43a-25de-52e2-b15b-8dfd327b7ecb",
  "b8e526f2-3425-59be-a7f4-8f767520e638",
  "f771ea22-d9ef-5c3c-8fe4-0dba5bef6ac0",
  "d69742e2-3113-51d0-8416-4a2f88eb0292",
  "70574b0f-9bf6-5142-877a-297691287155",
  "42efe428-645a-5e00-b1dd-92144faf29af",
  "0669dd74-a4f9-51e7-aa66-08baf7f71995",
  "06435b4a-5039-588f-9374-afda1e3c9589",
  "a1577bc0-3aab-4501-90f0-3c7d5dd78406",
  "b6965104-01e5-460f-ad18-d634e7d62d90",
  "f72ded5e-e287-52d6-afe9-90bc1ff523f9",
  "1cddcae5-6900-4cbc-9716-8c52db802bcb",
  "6716a4fb-9c9f-567c-a84a-36bad8046cbe",
  "da0b83e4-257b-53e2-a125-540a76bb00a9",
  "5031c9e1-3292-59ab-af27-92d5bd7bfbe8",
  "8158bbfb-5ba7-551e-8802-c8933cc3816d",
] as const;

export const SUILEND_SSUI_YIELD_POOL_ID = "f57bcee2-9eac-565b-a9a9-88c15e040196";

/** On-chain GraphQL reserve ids for the same major competitor pools that the capture returned. */
export const REQUIRED_ONCHAIN_POOL_IDS = [
  "current:HASUI",
  "current:HBTC",
  "current:SSUI",
  "current:SUI",
  "current:SVBTC",
  "current:USDC",
  "current:USDSUI",
  "current:XBTC",
  "fluid:USDC",
  "suilend:DEEP",
  "suilend:ETH",
  "suilend:HBTC",
  "suilend:SSUI",
  "suilend:SUI",
  "suilend:USDC",
  "suilend:USDSUI",
  "suilend:WBTC",
  "suilend:WAL",
  "suilend:LBTC",
  "suilend:XBTC",
  "suilend:SEND",
  "suilend:USDT",
  "suilend:SOL",
  "suilend:AUSD",
  "suilend:IKA",
  "suilend:STRATSUI",
  "suilend:ISUI",
  "current:USDT",
  "current:WBTC",
  "current:USDB",
] as const;

/** NAVI GraphQL pool ids other than 0, 10, and 34. Optional, but a present row must still be valid. */
export const OPTIONAL_GRAPHQL_POOL_IDS = [
  "1", "2", "3", "4", "5", "6", "7", "8", "9",
  "11", "12", "13", "14", "15", "16", "17", "18", "19",
  "20", "21", "22", "23", "24", "25", "26", "27", "28", "29",
  "30", "31", "32", "33",
] as const;

/** Volo vault ids observed on the 2027-01-01 live capture. Retire one with REQUIRED_ID_OVERRIDES. */
export const REQUIRED_VOLO_VAULT_IDS = [
  "0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8",
  "0x041b49dc6625e074f452b9bc60a9a828aebfbef29bcba119ad90a4b11ba405bf",
  "0xa97cc9a63710f905deb2da40d6548ce7a75ee3dfe4be0c1d553553d2059c31a3",
  "0x27936e146ec8c695d14a3b900d21a495d2396c0a99e3c6766f86d15fe91d3897",
  "0x1de0f2e5c4dac126fcc3831a8e909b68f1505fd5a216f0bf28debdab0f42836f",
  "0x828a61bb8d28928363356a72ac038c34746ef1dc92bd331ba9564dce9c1d759b",
  "0x9e5f6de2bbef99ab554c064765e762483a6babab1eac6b8ef328c521c01a266c",
  "0xc4814e8cf6bf3f2bdb1f1f90113af5810200556ec2556ab843877ffb9624a38a",
  "0x691557531d3b8a6ea5417d34a7eddd4defc08e4cb806277f48eb23c5e9b0c31f",
  "0x4b7349d64e06d296c894fba6aad84988a299981675eeb25bc2ac29878d878caa",
  "0x11fc786c0f0a1fde06510f710ac27410e8ec6185add014391cf49e598518ce7e",
  "0xd27fad0f910c9601c697c50aa5839d476fb9d2434809600c19eb93f3260898f2",
] as const;

export const CORE_NAVI_OVERRIDE_KEYS = [
  "naviPools:USDC",
  "naviPools:USDSUI",
  "naviPools:SUI",
  "graphqlPools:0",
  "graphqlPools:10",
  "graphqlPools:34",
] as const;

export interface ActiveOverride {
  id: string;
  action: "retired";
  reason: string;
}

export interface OverrideRead {
  active: ActiveOverride[];
  error: string | null;
}

function reasonOf(value: unknown): string | null {
  if (value === "retired") return "retired";
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as { value?: unknown; retired?: unknown; reason?: unknown };
  const reason = typeof record.reason === "string" ? record.reason.trim() : "";
  if (!reason) return null;
  if (record.value === null || record.retired === null) return reason;
  return null;
}

let cachedRaw: string | undefined;
let cachedRead: OverrideRead | null = null;

/** Read REQUIRED_ID_OVERRIDES. Malformed JSON and illegal values are errors, never ignored. */
export function readRequiredIdOverrides(): OverrideRead {
  const raw = process.env.REQUIRED_ID_OVERRIDES?.trim() ?? "";
  if (cachedRead && cachedRaw === raw) return cachedRead;
  const result = parseRequiredIdOverrides(raw);
  cachedRaw = raw;
  cachedRead = result;
  return result;
}

function parseRequiredIdOverrides(raw: string): OverrideRead {
  if (!raw) return { active: [], error: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const error = "REQUIRED_ID_OVERRIDES is malformed JSON";
    console.error(error);
    return { active: [], error };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const error = "REQUIRED_ID_OVERRIDES must be a JSON object";
    console.error(error);
    return { active: [], error };
  }
  const active: ActiveOverride[] = [];
  const known = knownOverrideKeys();
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!known.has(id)) {
      const error = `REQUIRED_ID_OVERRIDES key ${id} is unknown or has the wrong case`;
      console.error(error);
      return { active: [], error };
    }
    if ((CORE_NAVI_OVERRIDE_KEYS as readonly string[]).includes(id)) {
      const error = `REQUIRED_ID_OVERRIDES cannot retire core NAVI pool ${id}`;
      console.error(error);
      return { active: [], error };
    }
    const reason = reasonOf(value);
    if (!reason) {
      const error = `REQUIRED_ID_OVERRIDES value for ${id} must be "retired" or null with a reason string`;
      console.error(error);
      return { active: [], error };
    }
    active.push({ id, action: "retired", reason });
  }
  return { active, error: null };
}

export function knownOverrideKeys(): Set<string> {
  const keys = new Set<string>();
  for (const id of REQUIRED_YIELD_POOL_IDS) keys.add(`yields:${id}`);
  for (const id of REQUIRED_ONCHAIN_POOL_IDS) keys.add(`onchainPools:${id}`);
  for (const id of REQUIRED_VOLO_VAULT_IDS) keys.add(`voloVaults:${id}`);
  for (const id of REQUIRED_GRAPHQL_POOL_IDS) keys.add(`graphqlPools:${id}`);
  for (const id of CORE_NAVI_OVERRIDE_KEYS) keys.add(id);
  for (const symbol of [
    "SUI", "WUSDC", "WUSDT", "WETH", "CETUS", "VSUI", "HASUI", "NAVX", "WBTC", "AUSD",
    "USDC", "SUIETH", "USDY", "NS", "STBTC", "DEEP", "FDUSD", "BLUE", "BUCK", "SUIUSDT",
    "STSUI", "LBTC", "SOL", "WAL", "HAEDAL", "XBTC", "IKA", "ENZOBTC", "MBTC", "YBTC.B",
    "XAUM", "SUIUSDE", "USDSUI",
  ]) keys.add(`naviPools:${symbol}`);
  keys.add("chains:Sui");
  for (const slug of ["navi-lending", "suilend", "fluid-lending", "current-lending"]) {
    keys.add(`fees:${slug}`);
    keys.add(`revenue:${slug}`);
  }
  for (const coin of [
    "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI",
    "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC",
    "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI",
  ]) keys.add(`coinPrices:${coin}`);
  for (const slug of ["navi-lending", "suilend", "fluid-lending", "current-lending", "volo-lst", "volo-vault", "navi-curator"]) {
    keys.add(`protocol:${slug}:protocol:${slug}`);
  }
  return keys;
}

export function applyRequiredIdOverrides(ids: string[]): string[] {
  const retired = new Set(readRequiredIdOverrides().active.map((row) => row.id));
  return ids.filter((id) => !retired.has(id));
}

/** Pending owner decision. Default true keeps null optional fee and revenue values accepted. */
export function allowNullOptionalFeeRevenue(): boolean {
  return process.env.ALLOW_NULL_OPTIONAL_FEE_REVENUE !== "false";
}
