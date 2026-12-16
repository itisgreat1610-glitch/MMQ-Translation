/**
 * Pure PCM 16-bit signed little-endian <-> Float32 conversion,
 * exact 16kHz resampling, adaptive noise-gate DSP, RMS energy calculation,
 * WAV encoding, and Base64 utilities for Gemini Live & Precision Audio translation.
 */

export type NoiseReductionLevel = "off" | "balanced" | "strong";

export interface NoiseGateState {
  noiseFloor: number;
  gain: number;
}

export interface NoiseGateResult {
  processed: Float32Array;
  rawRms: number;
  outputRms: number;
  gateOpen: boolean;
  noiseFloor: number;
  threshold: number;
}

export function computeNoiseGateThreshold(
  level: NoiseReductionLevel,
  noiseFloor: number
): number {
  if (level === "off") return 0.012;
  const floorMin = level === "strong" ? 0.018 : 0.011;
  const multiplier = level === "strong" ? 2.6 : 1.9;
  return Math.max(floorMin, noiseFloor * multiplier);
}

export function createNoiseGateState(): NoiseGateState {
  return { noiseFloor: 0.008, gain: 1 };
}

export function resampleTo16k(
  input: Float32Array,
  inputSampleRate: number
): Float32Array {
  if (inputSampleRate === 16000 || input.length === 0) {
    return input;
  }
  const ratio = inputSampleRate / 16000;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const srcIndex = i * ratio;
    const low = Math.floor(srcIndex);
    const high = Math.min(low + 1, input.length - 1);
    const frac = srcIndex - low;
    output[i] = input[low] * (1 - frac) + input[high] * frac;
  }
  return output;
}

export function calculateRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Adaptive soft-knee noise gate / downward expander.
 * Tracks ambient room noise floor and smoothly attenuates background hum/chatter
 * while keeping voice speech full-scale without harsh clipping.
 */
export function applyNoiseGate(
  samples: Float32Array,
  level: NoiseReductionLevel,
  state: NoiseGateState
): NoiseGateResult {
  const rawRms = calculateRms(samples);

  if (level === "off") {
    state.gain = 1;
    const threshold = computeNoiseGateThreshold(level, state.noiseFloor);
    return {
      processed: samples,
      rawRms,
      outputRms: rawRms,
      gateOpen: rawRms >= threshold,
      noiseFloor: state.noiseFloor,
      threshold,
    };
  }

  const closedGain = level === "strong" ? 0.04 : 0.14; // ~-28 dB vs ~-17 dB

  const threshold = computeNoiseGateThreshold(level, state.noiseFloor);
  const gateOpen = rawRms >= threshold;

  // Adapt noise floor smoothly when room is quiet (or faster when room drops quieter)
  if (!gateOpen) {
    const alpha = rawRms < state.noiseFloor ? 0.25 : 0.06;
    state.noiseFloor = Math.min(
      0.045,
      Math.max(0.003, state.noiseFloor * (1 - alpha) + rawRms * alpha)
    );
  }

  const targetGain = gateOpen ? 1.0 : closedGain;
  const startGain = state.gain;
  // Fast attack (open quickly on consonant onset), gentler release
  const endGain =
    targetGain > startGain
      ? startGain + (targetGain - startGain) * 0.85
      : startGain + (targetGain - startGain) * 0.35;
  state.gain = endGain;

  const processed = new Float32Array(samples.length);
  const len = Math.max(1, samples.length - 1);
  for (let i = 0; i < samples.length; i++) {
    const g = startGain + ((endGain - startGain) * i) / len;
    processed[i] = samples[i] * g;
  }

  return {
    processed,
    rawRms,
    outputRms: calculateRms(processed),
    gateOpen,
    noiseFloor: state.noiseFloor,
    threshold,
  };
}

export function float32ToPcm16(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const clamped = Math.max(-1, Math.min(1, input[i]));
    output[i] =
      clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return output;
}

export function pcm16ToFloat32(input: Int16Array): Float32Array<ArrayBuffer> {
  const output = new Float32Array(new ArrayBuffer(input.length * 4));
  for (let i = 0; i < input.length; i++) {
    output[i] = input[i] / 32768;
  }
  return output;
}

interface Uint8ArrayWithToBase64 extends Uint8Array {
  toBase64?: () => string;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const native = bytes as Uint8ArrayWithToBase64;
  if (typeof native.toBase64 === "function") {
    return native.toBase64();
  }
  let binary = "";
  const chunkSize = 0x2000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk as unknown as number[]);
  }
  return btoa(binary);
}

export function pcm16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return bytesToBase64(bytes);
}

export function base64ToPcm16(base64: string): Int16Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 2));
}

export function concatFloat32Arrays(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

/**
 * Encodes 16kHz mono Float32 samples into a standard 16-bit PCM RIFF WAV file
 * represented as Base64 for high-accuracy multimodal audio translation.
 */
export function encodeFloat32ToWavBase64(
  samples16k: Float32Array,
  sampleRate = 16000
): string {
  const pcm16 = float32ToPcm16(samples16k);
  const dataByteLength = pcm16.byteLength;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataByteLength, true);

  const wavBytes = new Uint8Array(buffer);
  wavBytes.set(
    new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength),
    44
  );
  return bytesToBase64(wavBytes);
}
