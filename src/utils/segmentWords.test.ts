import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fallbackSplit, khmerClusters, splitWords } from "./segmentWords";

const KHMER = "ទំនិញត្រជាក់របស់យើងបានឆ្លងកាត់ច្រកព្រំដែនរួចរាល់ហើយ។";
const CHINESE = "我们的冷藏货物已经通过边境，今天下午四点到达金边仓库。";
const VIETNAMESE = "Lô hàng lạnh của chúng tôi đã thông quan tại cửa khẩu.";

const rejoin = (pieces: { text: string }[]) => pieces.map((p) => p.text).join("");

describe("splitWords", () => {
  it("splits a Khmer sentence into more than one piece and re-joins identically", () => {
    const pieces = splitWords(KHMER, "km");
    assert.ok(pieces.length > 1, `expected > 1 piece, got ${pieces.length}`);
    assert.equal(rejoin(pieces), KHMER);
  });

  it("splits Chinese into more than one piece and re-joins identically", () => {
    const pieces = splitWords(CHINESE, "zh");
    assert.ok(pieces.length > 1);
    assert.equal(rejoin(pieces), CHINESE);
  });

  it("keeps Vietnamese syllables intact and re-joins identically", () => {
    const pieces = splitWords(VIETNAMESE, "vi");
    assert.equal(rejoin(pieces), VIETNAMESE);
    assert.ok(pieces.filter((p) => p.wordLike).length >= 10);
  });

  it("marks punctuation and spaces as non-word pieces", () => {
    const pieces = splitWords("Hello, world.", "en");
    assert.deepEqual(
      pieces.filter((p) => p.wordLike).map((p) => p.text),
      ["Hello", "world"]
    );
    assert.equal(rejoin(pieces), "Hello, world.");
  });

  it("returns an empty list for empty text", () => {
    assert.deepEqual(splitWords("", "km"), []);
  });
});

describe("fallback splitter (no Intl.Segmenter)", () => {
  it("never starts a Khmer chunk with a dependent vowel, sign or coeng", () => {
    const chunks = khmerClusters(KHMER);
    assert.equal(chunks.join(""), KHMER);
    for (const chunk of chunks) {
      const first = chunk.codePointAt(0) ?? 0;
      const attachedOnly =
        (first >= 0x17b4 && first <= 0x17d3) || first === 0x17dd;
      assert.ok(!attachedOnly, `cluster starts with a combining mark: ${chunk}`);
    }
  });

  it("splits Khmer and Chinese into multiple chunks that re-join identically", () => {
    for (const [text, lang] of [
      [KHMER, "km"],
      [CHINESE, "zh"],
    ] as const) {
      const pieces = fallbackSplit(text, lang);
      assert.ok(pieces.length > 1);
      assert.equal(rejoin(pieces), text);
    }
  });

  it("splits Latin text on whitespace and re-joins identically", () => {
    const pieces = fallbackSplit(VIETNAMESE, "vi");
    assert.equal(rejoin(pieces), VIETNAMESE);
    assert.ok(pieces.some((p) => !p.wordLike));
  });
});
