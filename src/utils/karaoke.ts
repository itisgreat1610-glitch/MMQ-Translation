/**
 * Maps playback progress (0..1) onto per-word fill values (0..1), weighting
 * each word by its character count so long words take longer than short ones.
 * Pure and allocation-free per call when `out` is provided.
 */
export function computeWordFills(
  weights: readonly number[],
  progress: number,
  out: number[] = new Array<number>(weights.length)
): number[] {
  let total = 0;
  for (const w of weights) total += Math.max(1, w);
  const position = Math.min(1, Math.max(0, progress)) * total;

  let cursor = 0;
  for (let i = 0; i < weights.length; i++) {
    const weight = Math.max(1, weights[i]);
    const start = cursor;
    const end = cursor + weight;
    cursor = end;
    if (position >= end) out[i] = 1;
    else if (position <= start) out[i] = 0;
    else out[i] = (position - start) / weight;
  }
  return out;
}
