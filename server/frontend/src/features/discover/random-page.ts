export function randomOtherPage(
  currentPage: number,
  pageCount: number,
  random: () => number = Math.random,
): number {
  if (pageCount <= 1) {
    return 1;
  }
  const current = Math.min(Math.max(Math.trunc(currentPage), 1), pageCount);
  const raw = random();
  const value = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.999999999) : 0;
  const candidate = Math.floor(value * (pageCount - 1)) + 1;
  return candidate < current ? candidate : candidate + 1;
}
