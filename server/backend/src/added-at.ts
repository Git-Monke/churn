/**
 * The latest of the upstream dates as a normalized ISO timestamp. .NET services
 * send year 0001 for "never", which counts as missing, like an unparsable date.
 */
export function latestAddedAt(...values: (string | undefined)[]): string | undefined {
  const times = values
    .map((value) => (value === undefined ? Number.NaN : Date.parse(value)))
    .filter((time) => time > 0);
  return times.length > 0 ? new Date(Math.max(...times)).toISOString() : undefined;
}
