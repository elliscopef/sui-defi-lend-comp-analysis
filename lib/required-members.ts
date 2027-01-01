/** Core NAVI GraphQL pool ids for SUI, USDC, and USDSUI. */
export const REQUIRED_GRAPHQL_POOL_IDS = ["0", "10", "34"] as const;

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

/**
 * Owner override for retiring an upstream id without a code change.
 * Set REQUIRED_ID_OVERRIDES to a JSON object whose keys are required ids and
 * whose values are null to retire that id, or a replacement id string.
 * Example: {"naviPools:SUI":null}
 */
export function requiredIdOverrides(): Record<string, string | null> {
  const raw = process.env.REQUIRED_ID_OVERRIDES?.trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, string | null>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function applyRequiredIdOverrides(ids: string[]): string[] {
  const overrides = requiredIdOverrides();
  const out: string[] = [];
  for (const id of ids) {
    if (!(id in overrides)) {
      out.push(id);
      continue;
    }
    const next = overrides[id];
    if (typeof next === "string" && next) out.push(next);
  }
  return out;
}
