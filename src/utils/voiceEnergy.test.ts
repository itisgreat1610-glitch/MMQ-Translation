import test from "node:test";
import assert from "node:assert/strict";
import {
  VOICE_BAND_MIN_BIN,
  VOICE_BAND_MAX_BIN,
  computeVoiceBandEnergy,
  smoothVoiceEnergy,
} from "./voiceEnergy";

function createSpectrum(fill: (bin: number) => number): Uint8Array {
  const bins = new Uint8Array(128);
  for (let i = 0; i < bins.length; i++) {
    bins[i] = fill(i);
  }
  return bins;
}

test("exports expected default speech-band bin constants", () => {
  assert.equal(VOICE_BAND_MIN_BIN, 1);
  assert.equal(VOICE_BAND_MAX_BIN, 24);
});

test("quiet room ambient spectrum yields near-zero voice energy", () => {
  const quietRoom = createSpectrum((bin) => {
    if (bin >= 1 && bin <= 24) {
      return 8 + ((bin * 5) % 13); // 8..20 ambient noise floor
    }
    return 6;
  });

  const energy = computeVoiceBandEnergy(quietRoom);
  assert.ok(energy >= 0 && energy < 0.05, `expected < 0.05, got ${energy}`);
});

test("normal speech formant spectrum yields moderate voice energy between 0.4 and 0.7", () => {
  const normalSpeech = createSpectrum((bin) => {
    if (bin === 0) return 24;
    if (bin >= 1 && bin <= 24) {
      return 90 + Math.round(40 * Math.sin(((bin - 1) / 23) * Math.PI)); // 90..130
    }
    return 18;
  });

  const energy = computeVoiceBandEnergy(normalSpeech);
  assert.ok(
    energy >= 0.4 && energy <= 0.7,
    `expected between 0.4 and 0.7, got ${energy}`
  );
});

test("loud speech spectrum yields energy near 1.0", () => {
  const loudSpeech = createSpectrum((bin) => {
    if (bin === 0) return 64;
    if (bin >= 1 && bin <= 24) {
      return 175 + Math.round(55 * Math.sin(((bin - 1) / 23) * Math.PI)); // 175..230
    }
    return 40;
  });

  const energy = computeVoiceBandEnergy(loudSpeech);
  assert.ok(
    energy >= 0.9 && energy <= 1.0,
    `expected between 0.9 and 1.0, got ${energy}`
  );
});

test("high-frequency hiss outside the speech band yields near-zero energy", () => {
  const highFreqHiss = createSpectrum((bin) => {
    if (bin >= 40) return 200;
    if (bin >= 1 && bin <= 24) return 10;
    return 12;
  });

  const energy = computeVoiceBandEnergy(highFreqHiss);
  assert.ok(energy >= 0 && energy < 0.05, `expected < 0.05, got ${energy}`);
});

test("empty, all-zero, and invalid-bound inputs return exact 0", () => {
  assert.equal(computeVoiceBandEnergy(new Uint8Array(0)), 0);
  assert.equal(computeVoiceBandEnergy([]), 0);
  assert.equal(computeVoiceBandEnergy(new Uint8Array(128)), 0);

  const loud = createSpectrum(() => 220);
  assert.equal(computeVoiceBandEnergy(loud, { minBin: 24, maxBin: 10 }), 0);
  assert.equal(computeVoiceBandEnergy(loud, { minBin: -1, maxBin: 24 }), 0);
  assert.equal(computeVoiceBandEnergy(loud, { minBin: 128, maxBin: 140 }), 0);
  assert.equal(computeVoiceBandEnergy(new Uint8Array([255])), 0);
});

test("smoothVoiceEnergy attacks faster than it releases and decays to exact 0", () => {
  const afterAttackStep = smoothVoiceEnergy(0, 1);
  const afterReleaseStep = smoothVoiceEnergy(1, 0);

  const attackDelta = afterAttackStep - 0;
  const releaseDelta = 1 - afterReleaseStep;
  assert.ok(
    attackDelta > releaseDelta,
    `expected attack delta (${attackDelta}) > release delta (${releaseDelta})`
  );
  assert.ok(Math.abs(afterAttackStep - 0.35) < 1e-9);
  assert.ok(Math.abs(afterReleaseStep - 0.92) < 1e-9);

  // Decay from 1.0 toward 0 must eventually snap to exact 0
  let energy = 1;
  for (let frame = 0; frame < 120; frame++) {
    energy = smoothVoiceEnergy(energy, 0);
  }
  assert.equal(energy, 0);

  // Values below 0.002 snap directly to 0, and outputs clamp to [0, 1]
  assert.equal(smoothVoiceEnergy(0.002, 0), 0);
  assert.equal(smoothVoiceEnergy(1, 1.5, 1, 0.08), 1);
  assert.equal(smoothVoiceEnergy(-0.5, -1), 0);
});
