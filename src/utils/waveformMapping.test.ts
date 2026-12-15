import test from "node:test";
import assert from "node:assert/strict";
import {
  WAVEFORM_BAND_MIN_BIN,
  WAVEFORM_BAND_MAX_BIN,
  mapSpectrumToWaveformBars,
  registerEnergyTarget,
  unregisterEnergyTarget,
  publishVoiceEnergy,
  getEnergyTargetCount,
} from "./voiceEnergy";

function createSpectrum(fill: (bin: number) => number): Uint8Array {
  const bins = new Uint8Array(128);
  for (let i = 0; i < bins.length; i++) {
    bins[i] = fill(i);
  }
  return bins;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
  }
  return sum / values.length;
}

interface MockEnergyElement {
  isConnected: boolean;
  calls: Array<[string, string]>;
  style: {
    setProperty: (name: string, value: string) => void;
  };
}

function createMockElement(isConnected = true): MockEnergyElement {
  const calls: Array<[string, string]> = [];
  return {
    isConnected,
    calls,
    style: {
      setProperty(name: string, value: string) {
        calls.push([name, value]);
      },
    },
  };
}

test("exports expected waveform vocal-band bin constants", () => {
  assert.equal(WAVEFORM_BAND_MIN_BIN, 1);
  assert.equal(WAVEFORM_BAND_MAX_BIN, 45);
});

test("mapSpectrumToWaveformBars returns flat exact zeros for quiet room spectrum", () => {
  const quietRoom = createSpectrum((bin) => 6 + ((bin * 7) % 15)); // 6..20 across all 128 bins
  const bars = mapSpectrumToWaveformBars(quietRoom, 44);

  assert.equal(bars.length, 44);
  for (let i = 0; i < bars.length; i++) {
    assert.equal(bars[i], 0, `expected bar ${i} to be exact 0, got ${bars[i]}`);
  }
});

test("mapSpectrumToWaveformBars lights up left, middle, and right thirds for speech spectrum", () => {
  const speechSpectrum = createSpectrum((bin) => {
    if (bin === 0) return 28;
    // Vowel fundamentals & formants (bins 1..20)
    if (bin >= 1 && bin <= 20) {
      return 110 + Math.round(45 * Math.sin(((bin - 1) / 19) * Math.PI)); // 110..155
    }
    // Consonants & fricatives (bins 21..45)
    if (bin >= 21 && bin <= 45) {
      return 80 + Math.round(35 * Math.sin(((bin - 21) / 24) * Math.PI)); // 80..115
    }
    // High-frequency quiet tail (bins 46..127)
    return 10;
  });

  const bars = mapSpectrumToWaveformBars(speechSpectrum, 44);
  assert.equal(bars.length, 44);

  for (let i = 0; i < bars.length; i++) {
    assert.ok(
      bars[i] >= 0 && bars[i] <= 1,
      `expected bar ${i} within [0, 1], got ${bars[i]}`
    );
  }

  const leftMean = mean(bars.slice(0, 15)); // bars 0..14
  const middleMean = mean(bars.slice(15, 30)); // bars 15..29
  const rightMean = mean(bars.slice(30, 44)); // bars 30..43

  assert.ok(leftMean > 0.25, `expected left third mean > 0.25, got ${leftMean}`);
  assert.ok(
    middleMean > 0.25,
    `expected middle third mean > 0.25, got ${middleMean}`
  );
  assert.ok(
    rightMean > 0.25,
    `expected right/target third mean > 0.25, got ${rightMean}`
  );
});

test("mapSpectrumToWaveformBars rejects high-frequency hiss outside bins 1..45", () => {
  const highFreqHiss = createSpectrum((bin) => {
    if (bin >= 50) return 220;
    if (bin >= 1 && bin <= 45) return 8 + (bin % 11); // 8..18
    return 12;
  });

  const bars = mapSpectrumToWaveformBars(highFreqHiss, 44);
  assert.equal(bars.length, 44);
  for (let i = 0; i < bars.length; i++) {
    assert.equal(
      bars[i],
      0,
      `expected hiss bar ${i} to be exact 0, got ${bars[i]}`
    );
  }
});

test("mapSpectrumToWaveformBars reuses caller-provided out buffer in place and handles edge cases", () => {
  const speech = createSpectrum((bin) =>
    bin >= 1 && bin <= 45 ? 140 : 0
  );
  const reusable = new Array<number>(44).fill(-1);

  const first = mapSpectrumToWaveformBars(speech, 44, reusable);
  assert.strictEqual(first, reusable, "expected exact same array reference");
  assert.equal(reusable.length, 44);
  assert.ok(reusable.every((v) => v > 0.5 && v <= 1));

  // Subsequent call with empty spectrum zeroes the same buffer in place
  const second = mapSpectrumToWaveformBars(new Uint8Array(0), 44, reusable);
  assert.strictEqual(second, reusable, "expected exact same array reference");
  assert.ok(reusable.every((v) => v === 0));

  // Invalid bounds fill 0 in place
  const invalid = mapSpectrumToWaveformBars(speech, 44, reusable, {
    minBin: 45,
    maxBin: 10,
  });
  assert.strictEqual(invalid, reusable);
  assert.ok(reusable.every((v) => v === 0));

  // Linear interpolation across 2 bins into 3 bars (noiseFloor=0, gain=1)
  const ramp = new Uint8Array([0, 51, 153]); // bin 1 = 0.2, bin 2 = 0.6 -> midpoint = 0.4
  const interp = mapSpectrumToWaveformBars(ramp, 3, undefined, {
    minBin: 1,
    maxBin: 2,
    noiseFloor: 0,
    gain: 1,
  });
  assert.equal(interp.length, 3);
  assert.ok(Math.abs(interp[0] - 0.2) < 1e-6);
  assert.ok(Math.abs(interp[1] - 0.4) < 1e-6);
  assert.ok(Math.abs(interp[2] - 0.6) < 1e-6);
});

test("energy target subscriber bus broadcasts to multiple targets, resets on unregister, and prunes disconnected elements", () => {
  publishVoiceEnergy(0);
  const baselineCount = getEnergyTargetCount();

  const targetA = createMockElement(true);
  const targetB = createMockElement(true);
  const targetC = createMockElement(true);

  const cleanupA = registerEnergyTarget(targetA as unknown as HTMLElement);
  assert.equal(getEnergyTargetCount(), baselineCount + 1);
  assert.deepEqual(targetA.calls, [["--energy", "0"]]);

  // Publish non-zero energy before registering targetB to verify immediate sync
  publishVoiceEnergy(0.5);
  assert.deepEqual(targetA.calls.at(-1), ["--energy", "0.500"]);

  const cleanupB = registerEnergyTarget(targetB as unknown as HTMLElement);
  assert.equal(getEnergyTargetCount(), baselineCount + 2);
  assert.deepEqual(targetB.calls, [["--energy", "0.500"]]);

  // Both connected targets receive published energy (with clamping)
  publishVoiceEnergy(0.7534);
  assert.deepEqual(targetA.calls.at(-1), ["--energy", "0.753"]);
  assert.deepEqual(targetB.calls.at(-1), ["--energy", "0.753"]);

  publishVoiceEnergy(1.5);
  assert.deepEqual(targetA.calls.at(-1), ["--energy", "1.000"]);
  assert.deepEqual(targetB.calls.at(-1), ["--energy", "1.000"]);

  // Unregistering targetA via returned cleanup removes it and resets --energy to "0"
  cleanupA();
  assert.equal(getEnergyTargetCount(), baselineCount + 1);
  assert.deepEqual(targetA.calls.at(-1), ["--energy", "0"]);

  const targetACallsAfterCleanup = targetA.calls.length;
  publishVoiceEnergy(0.25);
  assert.equal(
    targetA.calls.length,
    targetACallsAfterCleanup,
    "unregistered targetA should not receive further updates"
  );
  assert.deepEqual(targetB.calls.at(-1), ["--energy", "0.250"]);

  // Disconnected element is automatically pruned on publish without writing
  registerEnergyTarget(targetC as unknown as HTMLElement);
  assert.equal(getEnergyTargetCount(), baselineCount + 2);
  const targetCCallsBeforeDisconnect = targetC.calls.length;
  targetC.isConnected = false;

  publishVoiceEnergy(0.8);
  assert.equal(
    getEnergyTargetCount(),
    baselineCount + 1,
    "disconnected targetC should be pruned"
  );
  assert.equal(
    targetC.calls.length,
    targetCCallsBeforeDisconnect,
    "disconnected targetC should not receive publish write"
  );
  assert.deepEqual(targetB.calls.at(-1), ["--energy", "0.800"]);

  // Direct unregisterEnergyTarget removes target cleanly
  const targetD = createMockElement(true);
  registerEnergyTarget(targetD as unknown as HTMLElement);
  assert.equal(getEnergyTargetCount(), baselineCount + 2);
  unregisterEnergyTarget(targetD as unknown as HTMLElement);
  assert.equal(getEnergyTargetCount(), baselineCount + 1);

  const targetDCallsAfterUnregister = targetD.calls.length;
  publishVoiceEnergy(0.4);
  assert.equal(targetD.calls.length, targetDCallsAfterUnregister);

  // Clean up remaining target and reset module energy state
  cleanupB();
  publishVoiceEnergy(0);
  assert.equal(getEnergyTargetCount(), baselineCount);
  assert.deepEqual(targetB.calls.at(-1), ["--energy", "0"]);
});
