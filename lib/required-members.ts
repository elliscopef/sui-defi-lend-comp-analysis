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
