export interface RecorderCallbacks {
  onLevel?: (level: number) => void;
  onUtterance?: (pcm: Float32Array) => void;
  onError?: (message: string) => void;
}

export interface StartOptions {
  auto?: boolean;
  silenceMs?: number;
  maxUtteranceMs?: number;
}

const TARGET_RATE = 16000;

/**
 * Microphone capture at 16 kHz mono. In "auto" mode it performs energy based
 * voice activity detection and hands back one utterance at a time, then
 * releases the microphone so Jarvis can speak without hearing itself.
 */
export class MicRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private chunks: Float32Array[] = [];
  private total = 0;
  private rate = TARGET_RATE;
  private running = false;
  private auto = false;
  private silenceMs = 1400;
  private maxUtteranceMs = 20000;

  private noiseFloor = 0.006;
  private speaking = false;
  private above = 0;
  private lastLoudAt = 0;
  private speechStart = 0;
  private lastEval = 0;
  private lastLevelAt = 0;
  private startedAt = 0;

  constructor(private readonly cb: RecorderCallbacks = {}) {}

  get isRunning(): boolean {
    return this.running;
  }

  get level(): number {
    return this.currentLevel;
  }

  private currentLevel = 0;

  async start(opts: StartOptions = {}): Promise<void> {
    if (this.running) return;
    this.auto = !!opts.auto;
    this.silenceMs = opts.silenceMs ?? 1400;
    this.maxUtteranceMs = opts.maxUtteranceMs ?? 20000;
    this.chunks = [];
    this.total = 0;
    this.speaking = false;
    this.above = 0;
    this.noiseFloor = 0.006;
    this.lastEval = 0;
    this.startedAt = performance.now();
    this.lastLoudAt = this.startedAt;

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: this.auto,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (err) {
      const e = err as Error;
      const msg =
        e.name === 'NotAllowedError'
          ? 'Microphone access was denied. Allow it in Windows Settings → Privacy → Microphone.'
          : e.name === 'NotFoundError'
            ? 'No microphone found.'
            : `Microphone error: ${e.message}`;
      this.cb.onError?.(msg);
      throw new Error(msg);
    }

    try {
      this.ctx = new AudioContext({ sampleRate: TARGET_RATE });
    } catch {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.rate = this.ctx.sampleRate;

    this.source = this.ctx.createMediaStreamSource(this.stream);

    try {
      await this.ctx.audioWorklet.addModule(new URL('audio-worklet.js', location.href).href);
      this.node = new AudioWorkletNode(this.ctx, 'recorder');
      (this.node as AudioWorkletNode).port.onmessage = (ev: MessageEvent) => {
        if (ev.data instanceof Float32Array) this.push(ev.data);
      };
    } catch {
      const sp = this.ctx.createScriptProcessor(1024, 1, 1);
      sp.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        this.push(new Float32Array(input));
      };
      this.node = sp;
    }

    this.source.connect(this.node as AudioNode);
    const silent = this.ctx.createGain();
    silent.gain.value = 0;
    (this.node as AudioNode).connect(silent);
    silent.connect(this.ctx.destination);

    this.running = true;
  }

  private push(chunk: Float32Array): void {
    if (!this.running) return;
    this.chunks.push(chunk);
    this.total += chunk.length;

    const now = performance.now();
    let sum = 0;
    for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
    const rms = Math.sqrt(sum / chunk.length);
    this.currentLevel = this.currentLevel * 0.7 + Math.min(1, rms * 7) * 0.3;
    if (now - this.lastLevelAt > 55) {
      this.lastLevelAt = now;
      this.cb.onLevel?.(this.currentLevel);
    }

    if (this.total - this.lastEval < 1600) return;
    this.lastEval = this.total;
    this.evaluate(now);
  }

  private evaluate(now: number): void {
    const window = this.tail(1600);
    let sum = 0;
    for (let i = 0; i < window.length; i++) sum += window[i] * window[i];
    const rms = Math.sqrt(sum / Math.max(1, window.length));
    const openThreshold = Math.max(this.noiseFloor * 3, 0.012);
    const closeThreshold = Math.max(this.noiseFloor * 2, 0.008);

    if (!this.speaking) {
      if (rms > openThreshold) {
        this.above++;
        if (this.above >= 2) {
          this.speaking = true;
          this.lastLoudAt = now;
          this.speechStart = Math.max(0, this.total - TARGET_RATE * 0.4);
        }
      } else {
        this.above = 0;
        this.noiseFloor = Math.min(0.05, Math.max(0.0015, this.noiseFloor * 0.94 + rms * 0.06));
      }
      return;
    }

    if (rms > closeThreshold) this.lastLoudAt = now;
    const silentFor = now - this.lastLoudAt;
    const utteranceMs = ((this.total - this.speechStart) / TARGET_RATE) * 1000;
    if (silentFor > this.silenceMs || utteranceMs > this.maxUtteranceMs) {
      const pcm = this.sliceFrom(this.speechStart);
      this.finish();
      if (pcm.length > TARGET_RATE * 0.45) this.cb.onUtterance?.(pcm);
    }
  }

  private tail(count: number): Float32Array {
    const out = new Float32Array(Math.min(count, this.total));
    let need = out.length;
    let idx = out.length - 1;
    for (let c = this.chunks.length - 1; c >= 0 && need > 0; c--) {
      const ch = this.chunks[c];
      for (let i = ch.length - 1; i >= 0 && need > 0; i--) out[idx--] = ch[i];
      need = idx + 1;
    }
    return out;
  }

  private sliceFrom(startSample: number): Float32Array {
    const out = new Float32Array(Math.max(0, this.total - startSample));
    let abs = 0;
    let w = 0;
    for (const ch of this.chunks) {
      for (let i = 0; i < ch.length; i++) {
        if (abs >= startSample) out[w++] = ch[i];
        abs++;
      }
    }
    return out.subarray(0, w);
  }

  private concat(): Float32Array {
    const out = new Float32Array(this.total);
    let off = 0;
    for (const ch of this.chunks) {
      out.set(ch, off);
      off += ch.length;
    }
    return out;
  }

  async stop(): Promise<Float32Array> {
    if (!this.running) return new Float32Array(0);
    const raw = this.concat();
    const rate = this.rate;
    this.finish();
    return rate === TARGET_RATE ? raw : resampleLinear(raw, rate, TARGET_RATE);
  }

  cancel(): void {
    this.finish();
  }

  private finish(): void {
    this.running = false;
    try {
      this.node?.disconnect();
      this.source?.disconnect();
      this.stream?.getTracks().forEach((t) => t.stop());
      void this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.node = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
    this.chunks = [];
    this.total = 0;
    this.speaking = false;
    this.above = 0;
    this.currentLevel = 0;
    this.cb.onLevel?.(0);
  }
}

function resampleLinear(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input;
  const ratio = to / from;
  const out = new Float32Array(Math.max(1, Math.floor(input.length * ratio)));
  for (let i = 0; i < out.length; i++) {
    const src = i / ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const f = src - i0;
    out[i] = input[i0] * (1 - f) + input[i1] * f;
  }
  return out;
}
