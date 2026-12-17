/**
 * AudioWorklet processor for MMQTranslator microphone capture.
 * Accumulates 128-sample Web Audio render quanta into 4096-sample frames
 * (matching the legacy ScriptProcessorNode cadence) and posts transferable
 * Float32Array buffers to the main thread for 16 kHz resampling and gating.
 */
class MmqPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._frameSize = 4096;
    this._buffer = new Float32Array(this._frameSize);
    this._offset = 0;
    this._stopped = false;

    this.port.onmessage = (event) => {
      if (event.data && event.data.type === "stop") {
        this._stopped = true;
      }
    };
  }

  process(inputs, outputs) {
    if (this._stopped) {
      return false;
    }

    // Keep outputs explicitly silent so downstream destination never echoes raw mic audio
    const output = outputs && outputs[0];
    if (output) {
      for (let ch = 0; ch < output.length; ch += 1) {
        output[ch].fill(0);
      }
    }

    const input = inputs && inputs[0];
    const channel = input && input[0];
    if (!channel || channel.length === 0) {
      return true;
    }

    let readOffset = 0;
    while (readOffset < channel.length) {
      const remaining = this._frameSize - this._offset;
      const toCopy = Math.min(remaining, channel.length - readOffset);
      this._buffer.set(
        channel.subarray(readOffset, readOffset + toCopy),
        this._offset
      );
      this._offset += toCopy;
      readOffset += toCopy;

      if (this._offset >= this._frameSize) {
        // Use structured clone (avoid transferable list quirks on iOS Safari WebKit)
        const frameCopy = this._buffer.slice();
        try {
          this.port.postMessage(frameCopy);
        } catch {
          // Fallback to plain ArrayBuffer clone if typed-array posting fails
          try {
            this.port.postMessage(frameCopy.buffer);
          } catch {
            // Ignore port posting error; main-thread watchdog falls back cleanly
          }
        }
        this._offset = 0;
      }
    }

    return true;
  }
}

registerProcessor("mmq-pcm-capture-processor", MmqPcmCaptureProcessor);
