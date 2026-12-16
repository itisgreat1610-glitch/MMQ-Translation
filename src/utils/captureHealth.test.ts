import test from "node:test";
import assert from "node:assert/strict";
import {
  CaptureHealthTracker,
  NO_FRAMES_TIMEOUT_MS,
  ZERO_AUDIO_TIMEOUT_MS,
} from "./captureHealth";

test("CaptureHealthTracker flags no frames after 2s and recovers on non-zero frame", () => {
  const tracker = new CaptureHealthTracker(1000);
  assert.equal(tracker.checkTimers(2500), null);

  const issue = tracker.checkTimers(1000 + NO_FRAMES_TIMEOUT_MS);
  assert.ok(issue);
  assert.equal(issue.code, "no_frames");

  // Does not spam duplicate issue
  assert.equal(tracker.checkTimers(1000 + NO_FRAMES_TIMEOUT_MS + 500), null);

  // Recovers when real audio frame arrives
  const rec = tracker.onFrame(0.02, 4000);
  assert.equal(rec.issue, null);
  assert.equal(rec.recovered, true);
});

test("CaptureHealthTracker flags 3s of all-zero samples and clears on real audio", () => {
  const tracker = new CaptureHealthTracker(1000);
  assert.equal(tracker.onFrame(0, 1200).issue, null);
  assert.equal(tracker.onFrame(0, 3500).issue, null);

  const zeroIssue = tracker.onFrame(0, 1200 + ZERO_AUDIO_TIMEOUT_MS);
  assert.ok(zeroIssue.issue);
  assert.equal(zeroIssue.issue.code, "silent_zeros");

  const recovered = tracker.onFrame(0.015, 5000);
  assert.equal(recovered.recovered, true);
});

test("CaptureHealthTracker watches track mute/end and context suspended/interrupted", () => {
  const tracker = new CaptureHealthTracker(1000);

  const muteIssue = tracker.onTrackMute();
  assert.equal(muteIssue?.code, "track_muted");
  assert.equal(muteIssue?.fatal, false);
  assert.equal(tracker.onTrackUnmute(), true);

  const intUpdate = tracker.onContextStateChange("interrupted");
  assert.equal(intUpdate.issue?.code, "context_interrupted");
  const resumeUpdate = tracker.onContextStateChange("running");
  assert.equal(resumeUpdate.recovered, true);

  const endIssue = tracker.onTrackEnded();
  assert.equal(endIssue?.code, "track_ended");
  assert.equal(endIssue?.fatal, true);
});
