/**
 * Pure voice-band FFT energy extraction and envelope smoothing helpers.
 * Designed for Web Audio AnalyserNode frequency data with fftSize = 256 (128 bins),
 * where bins 1..24 correspond to the ~180 Hz – 4.5 kHz human speech band at 44.1/48 kHz.
 */

export const VOICE_BAND_MIN_BIN = 1;
export const VOICE_BAND_MAX_BIN = 24;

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

let cachedFieldEl: HTMLElement | null = null;

/**
 * Writes `--energy` directly onto the isolated `.language-field` leaf element
 * (instead of `document.documentElement`) so style invalidation is scoped to
 * that single childless `contain: strict` layer rather than the full DOM tree.
 */
export function setLanguageFieldEnergy(value: number): void {
  if (typeof document === "undefined") return;
  if (!cachedFieldEl || !cachedFieldEl.isConnected) {
    cachedFieldEl = document.querySelector<HTMLElement>(".language-field");
  }
  if (!cachedFieldEl) return;
  const clamped = clamp01(value);
  cachedFieldEl.style.setProperty(
    "--energy",
    clamped === 0 ? "0" : clamped.toFixed(3)
  );
}
