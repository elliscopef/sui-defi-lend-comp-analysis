/** Sum only when every input is a confirmed number. Missing values stay unavailable. */
export function sumKnown(values: Array<number | null | undefined>): number | null {
  if (!values.length) return 0;
  let total = 0;
  for (const value of values) {
    if (value === null || value === undefined || Number.isNaN(value)) return null;
    total += value;
  }
  return total;
}

export function shareOf(part: number | null, total: number | null): number | null {
  if (part === null || total === null || total === 0) return null;
  return (part / total) * 100;
}
