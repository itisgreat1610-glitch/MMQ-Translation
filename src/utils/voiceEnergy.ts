/**
 * Pure voice-band FFT energy extraction and envelope smoothing helpers.
 * Designed for Web Audio AnalyserNode frequency data with fftSize = 256 (128 bins),
 * where bins 1..24 correspond to the ~180 Hz – 4.5 kHz human speech band at 44.1/48 kHz.
 */

export const VOICE_BAND_MIN_BIN = 1;
export const VOICE_BAND_MAX_BIN = 24;

// Speech fundamentals, formants, and consonants/fricatives up to ~8.4 kHz
// at 48 kHz with fftSize = 256 (128 bins).
export const WAVEFORM_BAND_MIN_BIN = 1;
export const WAVEFORM_BAND_MAX_BIN = 45;

const DEFAULT_NOISE_FLOOR = 0.08;
const DEFAULT_GAIN = 1.65;
const ZERO_SNAP_THRESHOLD = 0.002;

export interface VoiceBandEnergyOptions {
  minBin?: number;
  maxBin?: number;
  noiseFloor?: number;
  gain?: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

/**
 * Computes normalized speech-band energy in [0, 1] from AnalyserNode byte frequency data.
 * Averages frequencyData[i] / 255 over [minBin, Math.min(maxBin, frequencyData.length - 1)],
 * subtracts noiseFloor, scales by gain, and clamps to [0, 1].
 */
export function computeVoiceBandEnergy(
  frequencyData: ArrayLike<number>,
  options?: VoiceBandEnergyOptions
): number {
  if (!frequencyData || frequencyData.length === 0) {
    return 0;
  }

  const minBin = options?.minBin ?? VOICE_BAND_MIN_BIN;
  const maxBin = options?.maxBin ?? VOICE_BAND_MAX_BIN;
  const noiseFloor = options?.noiseFloor ?? DEFAULT_NOISE_FLOOR;
  const gain = options?.gain ?? DEFAULT_GAIN;

  if (
    !Number.isFinite(minBin) ||
    !Number.isFinite(maxBin) ||
    !Number.isFinite(noiseFloor) ||
    !Number.isFinite(gain) ||
    gain <= 0
  ) {
    return 0;
  }

  const start = Math.floor(minBin);
  const end = Math.min(Math.floor(maxBin), frequencyData.length - 1);

  if (start < 0 || end < start || start >= frequencyData.length) {
    return 0;
  }

  let sum = 0;
  for (let i = start; i <= end; i++) {
    const sample = frequencyData[i];
    sum += (Number.isFinite(sample) ? sample : 0) / 255;
  }

  const average = sum / (end - start + 1);
  return clamp01((average - noiseFloor) * gain);
}

/**
 * Asymmetric exponential envelope smoother (fast attack on speech onset, gentle release).
 * Snaps residual values below 0.002 to exact 0 and clamps output to [0, 1].
 */
export function smoothVoiceEnergy(
  prev: number,
  target: number,
  attack = 0.35,
  release = 0.08
): number {
  const safePrev = clamp01(prev);
  const safeTarget = clamp01(target);
  const alpha = clamp01(safeTarget > safePrev ? attack : release);
  const smoothed = safePrev + (safeTarget - safePrev) * alpha;

  if (!Number.isFinite(smoothed) || smoothed < ZERO_SNAP_THRESHOLD) {
    return 0;
  }

  return clamp01(smoothed);
}

/**
 * Maps Web Audio AnalyserNode byte frequency data across the vocal waveform band
 * (`WAVEFORM_BAND_MIN_BIN..WAVEFORM_BAND_MAX_BIN` by default) into `barCount`
 * normalized [0, 1] bar levels using linear bin interpolation, noise-floor
 * subtraction, and gain scaling. Reuses `out` in place when supplied.
 */
export function mapSpectrumToWaveformBars(
  frequencyData: ArrayLike<number>,
  barCount = 44,
  out?: number[],
  options?: VoiceBandEnergyOptions
): number[] {
  const safeCount =
    Number.isFinite(barCount) && barCount > 0 ? Math.floor(barCount) : 0;
  const result = out ?? new Array<number>(safeCount);
  if (result.length !== safeCount) {
    result.length = safeCount;
  }
  if (safeCount === 0) {
    return result;
  }

  const fillZero = (): number[] => {
    for (let i = 0; i < safeCount; i++) {
      result[i] = 0;
    }
    return result;
  };

  if (!frequencyData || frequencyData.length === 0) {
    return fillZero();
  }

  const minBin = options?.minBin ?? WAVEFORM_BAND_MIN_BIN;
  const maxBin = options?.maxBin ?? WAVEFORM_BAND_MAX_BIN;
  const noiseFloor = options?.noiseFloor ?? DEFAULT_NOISE_FLOOR;
  const gain = options?.gain ?? DEFAULT_GAIN;

  if (
    !Number.isFinite(minBin) ||
    !Number.isFinite(maxBin) ||
    !Number.isFinite(noiseFloor) ||
    !Number.isFinite(gain) ||
    gain <= 0
  ) {
    return fillZero();
  }

  const start = Math.floor(minBin);
  const end = Math.min(Math.floor(maxBin), frequencyData.length - 1);

  if (start < 0 || end < start || start >= frequencyData.length) {
    return fillZero();
  }

  const span = end - start;
  const denom = safeCount > 1 ? safeCount - 1 : 1;

  for (let i = 0; i < safeCount; i++) {
    const pos = safeCount > 1 ? start + (i / denom) * span : start;
    const lo = Math.floor(pos);
    const hi = Math.min(end, lo + 1);
    const frac = pos - lo;

    const rawLo = frequencyData[lo];
    const rawHi = frequencyData[hi];
    const sampleLo = Number.isFinite(rawLo) ? rawLo : 0;
    const sampleHi = Number.isFinite(rawHi) ? rawHi : 0;
    const val = (sampleLo + (sampleHi - sampleLo) * frac) / 255;

    result[i] = clamp01((val - noiseFloor) * gain);
  }

  return result;
}

const energyTargets = new Set<HTMLElement>();
let currentVoiceEnergy = 0;

function formatEnergyValue(value: number): string {
  const clamped = clamp01(value);
  return clamped === 0 ? "0" : clamped.toFixed(3);
}

/**
 * Registers an isolated element (e.g. `.language-field`) to receive direct
 * non-inherited `--energy` updates with zero DOM queries per frame.
 * Immediately writes the current energy value and returns an unregister
 * cleanup callback that removes the element and resets `--energy` to `"0"`.
 */
export function registerEnergyTarget(element: HTMLElement): () => void {
  energyTargets.add(element);
  element.style.setProperty("--energy", formatEnergyValue(currentVoiceEnergy));

  return () => {
    energyTargets.delete(element);
    element.style.setProperty("--energy", "0");
  };
}

/**
 * Removes an element from the scoped voice-energy subscriber bus.
 */
export function unregisterEnergyTarget(element: HTMLElement): void {
  energyTargets.delete(element);
}

/**
 * Publishes normalized voice energy in [0, 1] to all connected registered
 * target elements, pruning any disconnected elements automatically.
 */
export function publishVoiceEnergy(value: number): void {
  const clamped = clamp01(value);
  currentVoiceEnergy = clamped;
  const formatted = formatEnergyValue(clamped);

  for (const el of energyTargets) {
    if (!el.isConnected) {
      energyTargets.delete(el);
      continue;
    }
    el.style.setProperty("--energy", formatted);
  }
}

/**
 * Returns the number of currently registered energy target elements.
 */
export function getEnergyTargetCount(): number {
  return energyTargets.size;
}
