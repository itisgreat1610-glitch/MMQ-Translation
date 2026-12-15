import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeWordFills } from "./karaoke";
import {
  audioProgress,
  publishPlayback,
  subscribePlayback,
} from "./playbackProgress";

describe("computeWordFills", () => {
  const weights = [2, 6, 2]; // total 10

  it("is all zero at the start and all one at the end", () => {
    assert.deepEqual(computeWordFills(weights, 0), [0, 0, 0]);
    assert.deepEqual(computeWordFills(weights, 1), [1, 1, 1]);
  });

  it("fills words in reading order, weighted by length", () => {
    // progress 0.5 -> position 5: word 0 done (0..2), word 1 half (2..8 -> 3/6), word 2 not started
    const fills = computeWordFills(weights, 0.5);
    assert.equal(fills[0], 1);
    assert.ok(Math.abs(fills[1] - 0.5) < 1e-9);
    assert.equal(fills[2], 0);
  });

  it("never lets a later word fill before an earlier one", () => {
    for (let p = 0; p <= 1; p += 0.05) {
      const f = computeWordFills([3, 1, 4, 2, 5], p);
      for (let i = 1; i < f.length; i++) {
        assert.ok(f[i] <= f[i - 1] + 1e-9, `word ${i} ahead of word ${i - 1} at ${p}`);
      }
    }
  });

  it("clamps out-of-range progress and handles empty input", () => {
    assert.deepEqual(computeWordFills(weights, -1), [0, 0, 0]);
    assert.deepEqual(computeWordFills(weights, 5), [1, 1, 1]);
    assert.deepEqual(computeWordFills([], 0.5), []);
  });

  it("reuses a provided output buffer", () => {
    const out = [9, 9, 9];
    const result = computeWordFills(weights, 1, out);
    assert.equal(result, out);
    assert.deepEqual(out, [1, 1, 1]);
  });
});

describe("playback pub/sub", () => {
  it("delivers only to the matching segment and stops after unsubscribe", () => {
    const seen: Array<[number, boolean]> = [];
    const unsubscribe = subscribePlayback("seg-a", (p, a) => seen.push([p, a]));
    publishPlayback("seg-b", 0.2, true);
    publishPlayback("seg-a", 0.4, true);
    unsubscribe();
    publishPlayback("seg-a", 0.9, true);
    assert.deepEqual(seen, [[0.4, true]]);
  });

  it("reports 0 progress until the audio duration is known", () => {
    const fake = (currentTime: number, duration: number) =>
      ({ currentTime, duration }) as unknown as HTMLAudioElement;
    assert.equal(audioProgress(fake(1, NaN)), 0);
    assert.equal(audioProgress(fake(1, Infinity)), 0);
    assert.equal(audioProgress(fake(1, 4)), 0.25);
    assert.equal(audioProgress(fake(9, 4)), 1);
  });
});
