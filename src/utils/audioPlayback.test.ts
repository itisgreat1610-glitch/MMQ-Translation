import test from "node:test";
import assert from "node:assert/strict";
import {
  base64ToUint8Array,
  clampPlaybackRate,
  playBase64Audio,
} from "./audioPlayback";
import { bytesToBase64 } from "./audioPcm";

test("base64ToUint8Array decodes bytes accurately and handles empty input", () => {
  assert.equal(base64ToUint8Array("").byteLength, 0);

  const sample = new Uint8Array([0, 1, 127, 128, 254, 255, 42, 99]);
  const encoded = bytesToBase64(sample);
  const decoded = base64ToUint8Array(encoded);
  assert.deepEqual(Array.from(decoded), Array.from(sample));
});

test("bytesToBase64 handles large 256KB audio buffers accurately without stack overflow", () => {
  const big = new Uint8Array(256 * 1024);
  for (let i = 0; i < big.length; i++) {
    big[i] = (i * 31) & 0xff;
  }
  const encoded = bytesToBase64(big);
  const decoded = base64ToUint8Array(encoded);
  assert.equal(decoded.byteLength, big.byteLength);
  assert.equal(decoded[0], big[0]);
  assert.equal(decoded[12345], big[12345]);
  assert.equal(decoded[big.length - 1], big[big.length - 1]);
});

test("playBase64Audio settles immediately on cancel() and on HTMLAudioElement pause (no deadlock)", async () => {
  const g = globalThis as Record<string, unknown>;
  const origAudio = g.Audio;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const mockAudios: MockHtmlAudio[] = [];

  class MockHtmlAudio {
    src: string;
    duration = 2.0;
    currentTime = 0.5;
    ended = false;
    paused = false;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onpause: (() => void) | null = null;

    constructor(src: string) {
      this.src = src;
      mockAudios.push(this);
    }

    addEventListener() {}
    removeEventListener() {}

    play() {
      this.paused = false;
      return Promise.resolve();
    }

    pause() {
      this.paused = true;
      this.onpause?.();
    }
  }

  g.Audio = MockHtmlAudio;
  URL.createObjectURL = () => {
    const u = `blob:mock-${createdUrls.length + 1}`;
    createdUrls.push(u);
    return u;
  };
  URL.revokeObjectURL = (u: string) => {
    revokedUrls.push(u);
  };

  try {
    const sampleB64 = bytesToBase64(new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]));

    // 1. External pause (e.g., OS headset tap or user Mute) resolves finished without hanging
    const p1 = playBase64Audio({ audioBase64: sampleB64, tailMs: 5000 });
    await new Promise((r) => setTimeout(r, 10));
    const audio1 = mockAudios[0];
    assert.ok(audio1, "Expected HTMLAudioElement fallback to instantiate");
    audio1.pause(); // triggers onpause with ended=false
    await p1.finished;
    assert.equal(revokedUrls.length, 1, "Blob URL should be revoked after pause");

    // 2. Explicit cancel() resolves immediately and is idempotent
    const p2 = playBase64Audio({ audioBase64: sampleB64, tailMs: 5000 });
    await new Promise((r) => setTimeout(r, 10));
    p2.cancel();
    p2.cancel();
    await p2.finished;
    assert.equal(revokedUrls.length, 2, "Blob URL should be revoked after cancel");
  } finally {
    g.Audio = origAudio;
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
});

test("playBase64Audio settles gracefully on empty or invalid base64", async () => {
  const p1 = playBase64Audio({ audioBase64: "" });
  await p1.finished;

  const p2 = playBase64Audio({ audioBase64: "%%%not-valid-base64%%%" });
  await p2.finished;
});

test("clampPlaybackRate keeps speed within safe natural bounds", () => {
  assert.equal(clampPlaybackRate(undefined), 1);
  assert.equal(clampPlaybackRate(1.15), 1.15);
  assert.equal(clampPlaybackRate(0.2), 0.75);
  assert.equal(clampPlaybackRate(3.0), 1.5);
});
