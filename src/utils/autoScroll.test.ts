import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
  distanceFromScrollBottom,
  isNearScrollBottom,
} from "./autoScroll";

test("distanceFromScrollBottom computes remaining scroll pixels accurately and clamps negatives", () => {
  assert.equal(
    distanceFromScrollBottom({
      scrollTop: 500,
      clientHeight: 400,
      scrollHeight: 900,
    }),
    0
  );
  assert.equal(
    distanceFromScrollBottom({
      scrollTop: 420,
      clientHeight: 400,
      scrollHeight: 900,
    }),
    80
  );
  assert.equal(
    distanceFromScrollBottom({
      scrollTop: 600,
      clientHeight: 400,
      scrollHeight: 900,
    }),
    0
  );
});

test("isNearScrollBottom stays pinned within threshold and unpins when user scrolls up", () => {
  assert.equal(
    isNearScrollBottom({
      scrollTop: 500,
      clientHeight: 400,
      scrollHeight: 900,
    }),
    true
  );
  assert.equal(
    isNearScrollBottom({
      scrollTop: 900 - 400 - AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
      clientHeight: 400,
      scrollHeight: 900,
    }),
    true
  );
  assert.equal(
    isNearScrollBottom({
      scrollTop: 900 - 400 - AUTO_SCROLL_BOTTOM_THRESHOLD_PX - 1,
      clientHeight: 400,
      scrollHeight: 900,
    }),
    false
  );
});
