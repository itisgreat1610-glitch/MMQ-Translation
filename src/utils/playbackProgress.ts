/**
 * Tiny pub/sub that links "which segment is being spoken" to "how far the
 * audio has played", so a caption can fill word by word in sync.
 *
 * Only audio played through an HTMLAudioElement for a *known* segment is
 * tracked (Replay, and precision-mode live replies). Stream-mode PCM chunks
 * are not linked to a segment until the turn ends, so they are not tracked.
 *
 * One rAF loop runs per playing audio element and stops on ended / error /
 * pause. Subscribers write to the DOM through refs; nothing here renders.
 */
export type PlaybackListener = (progress: number, active: boolean) => void;

const listeners = new Map<string, Set<PlaybackListener>>();

export function subscribePlayback(
  segmentId: string,
  listener: PlaybackListener
): () => void {
  let set = listeners.get(segmentId);
  if (!set) {
    set = new Set();
    listeners.set(segmentId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(segmentId);
  };
}

export function publishPlayback(
  segmentId: string,
  progress: number,
  active: boolean
): void {
  const set = listeners.get(segmentId);
  if (!set) return;
  for (const listener of set) listener(progress, active);
}

/** Progress 0..1 of an audio element; 0 until its duration is known. */
export function audioProgress(audio: HTMLAudioElement): number {
  const duration = audio.duration;
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(1, Math.max(0, audio.currentTime / duration));
}

/**
 * Starts publishing progress for `segmentId` while `audio` plays. Returns a
 * stop function (also called automatically on ended / error / pause).
 */
export function trackAudioPlayback(
  segmentId: string,
  audio: HTMLAudioElement
): () => void {
  let frame = 0;
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    publishPlayback(segmentId, audioProgress(audio), true);
    frame = requestAnimationFrame(tick);
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    audio.removeEventListener("ended", stop);
    audio.removeEventListener("error", stop);
    audio.removeEventListener("pause", stop);
    publishPlayback(segmentId, 1, false);
  };

  audio.addEventListener("ended", stop);
  audio.addEventListener("error", stop);
  audio.addEventListener("pause", stop);
  frame = requestAnimationFrame(tick);
  return stop;
}
