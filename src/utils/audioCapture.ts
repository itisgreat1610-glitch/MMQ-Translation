import {
  applyNoiseGate,
  createNoiseGateState,
  resampleTo16k,
  type NoiseGateResult,
  type NoiseReductionLevel,
} from "./audioPcm";

export interface AudioInputOption {
  deviceId: string;
  label: string;
}

export interface NoiseReducedCapture {
  context: AudioContext;
  stream: MediaStream;
  analyser: AnalyserNode;
  setNoiseReduction: (level: NoiseReductionLevel) => void;
  stop: () => void;
}

export async function listAudioInputDevices(): Promise<AudioInputOption[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === "audioinput")
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Microphone ${idx + 1}`,
      }));
  } catch {
    return [];
  }
}

/**
 * Opens a microphone (including Bluetooth clip-on mics via deviceId),
 * builds a hardware-friendly Web Audio DSP chain (high-pass rumble filter,
 * voice low-pass anti-alias filter, dynamics compressor, adaptive noise gate),
 * resamples to exact 16,000 Hz, and routes through a zero-gain sink so raw mic
 * audio never echoes back through local speakers.
 */
export async function startNoiseReducedCapture(options: {
  deviceId?: string;
  noiseReduction: NoiseReductionLevel;
  onAudioFrame: (frame: NoiseGateResult) => void;
}): Promise<NoiseReducedCapture> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      "Microphone capture is unavailable in this browser context. Use HTTPS or localhost."
    );
  }

  let currentLevel: NoiseReductionLevel = options.noiseReduction;
  const gateState = createNoiseGateState();

  const audioConstraints: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: currentLevel !== "off",
    autoGainControl: true,
    ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
  };

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: audioConstraints,
  });

  const context = new AudioContext();
  try {
    await context.resume();
  } catch (err) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    void context.close();
    throw err;
  }

  const source = context.createMediaStreamSource(stream);

  // 1. High-pass filter cuts AC hum, air-conditioner rumble, and table/wind thumps
  const highPass = context.createBiquadFilter();
  highPass.type = "highpass";
  highPass.Q.value = 0.707;

  // 2. Low-pass filter removes high-frequency hiss above voice clarity band
  const lowPass = context.createBiquadFilter();
  lowPass.type = "lowpass";
  lowPass.Q.value = 0.707;

  // 3. Gentle vocal compressor evens out Bluetooth & distant speakers
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.knee.value = 18;
  compressor.ratio.value = 3.2;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.18;

  const applyFilterTuning = (level: NoiseReductionLevel) => {
    if (level === "off") {
      highPass.frequency.value = 20;
      lowPass.frequency.value = Math.min(20000, context.sampleRate / 2 - 100);
      compressor.ratio.value = 1;
    } else if (level === "balanced") {
      highPass.frequency.value = 95;
      lowPass.frequency.value = 7400;
      compressor.ratio.value = 3.0;
    } else {
      highPass.frequency.value = 135;
      lowPass.frequency.value = 6800;
      compressor.ratio.value = 4.0;
    }
  };

  applyFilterTuning(currentLevel);

  const analyser = context.createAnalyser();
  analyser.fftSize = 256;

  const processor = context.createScriptProcessor(4096, 1, 1);

  const zeroGain = context.createGain();
  zeroGain.gain.value = 0;

  source.connect(highPass);
  highPass.connect(lowPass);
  lowPass.connect(compressor);
  compressor.connect(analyser);
  analyser.connect(processor);
  processor.connect(zeroGain);
  zeroGain.connect(context.destination);

  processor.onaudioprocess = (event) => {
    const rawChannel = event.inputBuffer.getChannelData(0);
    const samples16k = resampleTo16k(
      new Float32Array(rawChannel),
      context.sampleRate
    );
    const gated = applyNoiseGate(samples16k, currentLevel, gateState);
    options.onAudioFrame(gated);
  };

  return {
    context,
    stream,
    analyser,
    setNoiseReduction(level: NoiseReductionLevel) {
      currentLevel = level;
      applyFilterTuning(level);
    },
    stop() {
      try {
        processor.disconnect();
        zeroGain.disconnect();
        analyser.disconnect();
        compressor.disconnect();
        lowPass.disconnect();
        highPass.disconnect();
        source.disconnect();
      } catch {
        // Ignore teardown errors
      }
      for (const track of stream.getTracks()) {
        track.stop();
      }
      void context.close();
    },
  };
}
