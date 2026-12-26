/** Prefix sums allow jumping directly to a match without mounting earlier rows. */
export function rowOffsets(heights: readonly number[]) {
  const offsets = [0];
  for (const height of heights)
    offsets.push(offsets[offsets.length - 1] + Math.max(1, height));
  return offsets;
}
export function rowAt(offsets: readonly number[], y: number) {
  let lo = 0,
    hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1] <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
export function windowRange(
  offsets: readonly number[],
  top: number,
  height: number,
  overscan = height,
) {
  const count = offsets.length - 1;
  if (top + height + overscan <= 0 || top - overscan >= offsets[count])
    return [0, 0] as const;
  const start = rowAt(offsets, Math.max(0, top - overscan));
  const end = Math.min(
    count,
    rowAt(offsets, Math.max(0, top + height + overscan)) + 1,
  );
  return [start, end] as const;
}
export function estimateMatchHeight(
  clipCount: number,
  day: boolean,
  width: number,
  spacing: number,
  font: number,
  short: boolean,
) {
  const banner = Math.max(102, 75 * spacing);
  const gap = 11 * spacing,
    padding = 12 * spacing;
  const cols = Math.max(
    1,
    Math.floor(
      (width - 4 - 2 * padding + gap) / ((banner * 1.5 * 16) / 9 + 2 + gap),
    ),
  );
  const clipRows = Math.ceil(clipCount / cols);
  const clips = clipRows
    ? 2 * padding + clipRows * (banner * 1.5 + 72 * font) + (clipRows - 1) * gap
    : 0;
  return (
    banner +
    2 +
    12 * spacing +
    clips +
    (day ? (short ? 22 : 29) + 21 * font : 0)
  );
}
