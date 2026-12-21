/**
 * Real-time Gemini Live API WebSocket client (gemini-4-live + Eclipse voice).
 * Features:
 * - Adaptive jitter buffer (zero mid-word gaps or stuttering)
 * - Master DynamicsCompressor + GainNode (warm, distortion-free, pop-free barge-in)
 * - Contiguous burst scheduling with gap-only micro fade-in (no seam clicks or tremolo)
 * - Continuous anti-aliased linear-interpolated 16 kHz PCM mic resampler
 * - Silent-gain mic capture sink (fixes Android WebView loopback/fracture glitches)
 * - Odd-byte PCM carry safety + dynamic output sample rate parsing
 */

const INPUT_SAMPLE_RATE = 16000;
const DEFAULT_OUTPUT_SAMPLE_RATE = 24000;
const INITIAL_JITTER_SEC = 0.14; // 140ms cushion at start of each AI utterance
const UNDERRUN_CUSHION_SEC = 0.10; // 100ms recovery cushion if network stalls mid-turn
const FADE_IN_SAMPLES = 96; // 4ms @ 24kHz — applied ONLY when recovering from silence/gap
const FADE_OUT_MS = 22; // smooth gain ramp down on barge-in interruption

export interface LiveClientCallbacks {
  onStateChange?: (state: 'connecting' | 'live' | 'error' | 'closed') => void;
  onUserText?: (text: string) => void;
  onAiText?: (text: string) => void;
  onSpeakingChange?: (speaking: boolean) => void;
  onTurnComplete?: () => void;
  onInterrupted?: () => void;
  onError?: (msg: string) => void;
  onLevelChange?: (level: number) => void;
}

export interface LiveStartOptions {
  fileName?: string;
  pageNumber?: number | null;
  pageImage?: string | null;
  mode?: 'fast' | 'strong';
  pace?: number;
}

/**
 * Stateful anti-aliased linear-interpolated resampler down to 16 kHz Int16 mono PCM.
 * Keeps fractional phase & 1-pole low-pass state across frames so chunk boundaries never click.
 */
class SmoothMicResampler {
  private lpState = 0;
  private phase = 0;
  private prevSample = 0;

  reset() {
    this.lpState = 0;
    this.phase = 0;
    this.prevSample = 0;
  }

  process(input: Float32Array, fromRate: number, toRate: number): Uint8Array {
    if (input.length === 0) return new Uint8Array(0);
    if (fromRate === toRate) {
      const out = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) {
        const s = Math.max(-1, Math.min(1, input[i]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      return new Uint8Array(out.buffer);
    }

    // Gentle 1-pole low-pass filter (~7 kHz cutoff) to eliminate aliasing buzz before downsampling
    const cutoff = Math.min(toRate * 0.44, 7000);
    const rc = 1 / (2 * Math.PI * cutoff);
    const dt = 1 / fromRate;
    const alpha = dt / (rc + dt);

    const filtered = new Float32Array(input.length);
    let lp = this.lpState;
    for (let i = 0; i < input.length; i++) {
      lp += alpha * (input[i] - lp);
      filtered[i] = lp;
    }
    this.lpState = lp;

    const step = fromRate / toRate;
    const estLen = Math.ceil((input.length - this.phase) / step) + 2;
    const temp = new Int16Array(Math.max(1, estLen));
    let outIdx = 0;
    let pos = this.phase;

    while (pos < input.length - 1) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = idx < 0 ? this.prevSample : filtered[idx];
      const s1 = filtered[idx + 1];
      const sample = s0 + (s1 - s0) * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      temp[outIdx++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      pos += step;
    }

    this.phase = pos - input.length;
    this.prevSample = filtered[input.length - 1];
    return new Uint8Array(temp.buffer, 0, outIdx * 2);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export class GeminiLiveClient {
  private ws: WebSocket | null = null;
  private micStream: MediaStream | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private outputGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private silentSink: GainNode | null = null;
  private resampler = new SmoothMicResampler();
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private pendingByte: number | null = null;
  private speaking = false;
  private muted = false;
  private active = false;
  private callbacks: LiveClientCallbacks = {};
  private idleTimer = 0;
  private stopFadeTimer = 0;

  setCallbacks(cb: LiveClientCallbacks) {
    this.callbacks = cb;
  }

  isActive() {
    return this.active;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
  }

  sendPace(pace: number) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'pace', pace }));
    }
  }

  sendPageImage(pageImage: string) {
    if (this.ws?.readyState === WebSocket.OPEN && pageImage) {
      this.ws.send(JSON.stringify({ type: 'image', data: pageImage }));
    }
  }

  sendText(text: string) {
    if (this.ws?.readyState === WebSocket.OPEN && text.trim()) {
      this.ws.send(JSON.stringify({ type: 'text', text: text.trim() }));
    }
  }

  private setSpeaking(val: boolean) {
    if (this.speaking === val) return;
    this.speaking = val;
    this.callbacks.onSpeakingChange?.(val);
  }

  private ensureOutputGraph(ctx: AudioContext): GainNode {
    if (!this.compressor) {
      const comp = ctx.createDynamicsCompressor();
      // Gentle studio leveling so Gemini voice stays silky warm with zero harsh peaks/clipping
      comp.threshold.setValueAtTime(-14, ctx.currentTime);
      comp.knee.setValueAtTime(20, ctx.currentTime);
      comp.ratio.setValueAtTime(3, ctx.currentTime);
      comp.attack.setValueAtTime(0.005, ctx.currentTime);
      comp.release.setValueAtTime(0.14, ctx.currentTime);
      comp.connect(ctx.destination);
      this.compressor = comp;
    }
    if (!this.outputGain) {
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(1, ctx.currentTime);
      gain.connect(this.compressor);
      this.outputGain = gain;
    }
    return this.outputGain;
  }

  private stopPlayback(immediate = false) {
    window.clearTimeout(this.idleTimer);
    window.clearTimeout(this.stopFadeTimer);
    this.pendingByte = null;

    const ctx = this.outputCtx;
    const gain = this.outputGain;
    const toStop = Array.from(this.activeSources);
    this.activeSources.clear();

    if (toStop.length === 0) {
      if (ctx) {
        this.nextStartTime = ctx.currentTime;
        if (gain) {
          gain.gain.cancelScheduledValues(ctx.currentTime);
          gain.gain.setValueAtTime(1, ctx.currentTime);
        }
      } else {
        this.nextStartTime = 0;
      }
      this.setSpeaking(false);
      return;
    }

    if (immediate || !ctx || !gain) {
      for (const src of toStop) {
        try {
          src.onended = null;
          src.stop();
        } catch {
          // ignore
        }
      }
      if (ctx) this.nextStartTime = ctx.currentTime;
      this.setSpeaking(false);
      return;
    }

    // Pop-free 22ms ramp down on barge-in interruption
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
    gain.gain.linearRampToValueAtTime(0.0001, now + FADE_OUT_MS / 1000);
    this.nextStartTime = now + FADE_OUT_MS / 1000 + 0.02;
    this.setSpeaking(false);

    this.stopFadeTimer = window.setTimeout(() => {
      for (const src of toStop) {
        try {
          src.onended = null;
          src.stop();
        } catch {
          // ignore
        }
      }
      if (this.outputCtx && this.outputGain && this.outputCtx.state !== 'closed') {
        const t = this.outputCtx.currentTime;
        this.outputGain.gain.cancelScheduledValues(t);
        this.outputGain.gain.setValueAtTime(1, t);
        if (this.activeSources.size === 0) {
          this.nextStartTime = t;
        }
      }
    }, FADE_OUT_MS + 10);
  }

  private scheduleAudio(base64Pcm: string, rawSampleRate?: number) {
    const ctx = this.outputCtx;
    if (!ctx || !this.active) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const decoded = base64ToUint8(base64Pcm);
    if (decoded.byteLength === 0) return;

    // Prepend any odd carry byte from the previous chunk so Int16 alignment never shifts
    let bytes: Uint8Array;
    if (this.pendingByte !== null) {
      bytes = new Uint8Array(decoded.byteLength + 1);
      bytes[0] = this.pendingByte;
      bytes.set(decoded, 1);
      this.pendingByte = null;
    } else {
      bytes = decoded;
    }

    if (bytes.byteLength % 2 === 1) {
      this.pendingByte = bytes[bytes.byteLength - 1];
      bytes = bytes.subarray(0, bytes.byteLength - 1);
    }

    const sampleCount = Math.floor(bytes.byteLength / 2);
    if (sampleCount <= 0) return;

    const sampleRate =
      typeof rawSampleRate === 'number' && rawSampleRate >= 8000 && rawSampleRate <= 48000
        ? rawSampleRate
        : DEFAULT_OUTPUT_SAMPLE_RATE;

    const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
    const buffer = ctx.createBuffer(1, sampleCount, sampleRate);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      const s = view.getInt16(i * 2, true) / 32768;
      ch[i] = s < -1 ? -1 : s > 1 ? 1 : s;
    }

    const now = ctx.currentTime;
    const isFreshStart = this.activeSources.size === 0 && this.nextStartTime <= now + 0.005;
    const isUnderrun = !isFreshStart && this.nextStartTime < now;

    // Apply micro fade-in ONLY after silence or underrun — never touch contiguous chunks!
    if (isFreshStart || isUnderrun) {
      const fadeLen = Math.min(FADE_IN_SAMPLES, sampleCount);
      for (let i = 0; i < fadeLen; i++) {
        ch[i] *= i / fadeLen;
      }
    }

    // Ensure master gain is cleanly restored before scheduling new speech
    const output = this.ensureOutputGraph(ctx);
    if (isFreshStart) {
      window.clearTimeout(this.stopFadeTimer);
      output.gain.cancelScheduledValues(now);
      output.gain.setValueAtTime(1, now);
    }

    const startAt = isFreshStart
      ? now + INITIAL_JITTER_SEC
      : isUnderrun
        ? now + UNDERRUN_CUSHION_SEC
        : this.nextStartTime;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(output);

    this.nextStartTime = startAt + buffer.duration;
    this.activeSources.add(src);
    this.setSpeaking(true);

    src.onended = () => {
      this.activeSources.delete(src);
      window.clearTimeout(this.idleTimer);
      if (this.activeSources.size === 0) {
        this.idleTimer = window.setTimeout(() => {
          if (this.activeSources.size === 0) {
            this.pendingByte = null;
            this.setSpeaking(false);
          }
        }, 160);
      }
    };
    src.start(startAt);
  }

  async start(opts: LiveStartOptions = {}) {
    if (this.active) return;
    this.active = true;
    this.muted = false;
    this.pendingByte = null;
    this.resampler.reset();
    this.callbacks.onStateChange?.('connecting');

    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) {
      this.active = false;
      this.callbacks.onStateChange?.('error');
      this.callbacks.onError?.('Is browser me real-time audio support nahi hai.');
      return;
    }

    // Create both audio contexts right inside the user gesture so Android allows playback & mic
    try {
      this.outputCtx = new AudioCtx({ latencyHint: 'playback' });
      this.ensureOutputGraph(this.outputCtx);
      this.outputCtx.resume().catch(() => {});
      this.inputCtx = new AudioCtx({ latencyHint: 'interactive' });
      this.inputCtx.resume().catch(() => {});
    } catch {
      try {
        this.outputCtx = new AudioCtx();
        this.ensureOutputGraph(this.outputCtx);
        this.outputCtx.resume().catch(() => {});
        this.inputCtx = new AudioCtx();
        this.inputCtx.resume().catch(() => {});
      } catch {
        this.stop();
        this.callbacks.onError?.('Audio start nahi ho paya.');
        return;
      }
    }

    // Request clean, echo-cancelled microphone access
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (err: any) {
      const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
      this.stop();
      this.callbacks.onStateChange?.('error');
      this.callbacks.onError?.(
        denied
          ? 'Mic permission allow karo (lock icon → Microphone → Allow).'
          : 'Mic start nahi ho paya. Check karo koi aur app mic use na kar rahi ho.'
      );
      return;
    }

    if (!this.active) {
      this.stop();
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/live`);
    this.ws = ws;

    ws.onopen = () => {
      if (!this.active) return;
      ws.send(
        JSON.stringify({
          type: 'start',
          fileName: opts.fileName || '',
          pageNumber: opts.pageNumber ?? null,
          pageImage: opts.pageImage ?? null,
          mode: opts.mode || 'fast',
          pace: opts.pace ?? 1,
        })
      );

      // Stream smooth 16 kHz PCM mic chunks through a SILENT sink (zero Android loopback/fracture)
      try {
        if (!this.inputCtx || !this.micStream) return;
        const source = this.inputCtx.createMediaStreamSource(this.micStream);
        // 4096 frames (~85ms @ 48kHz) stays ultra-responsive while preventing UI-thread dropouts
        const processor = this.inputCtx.createScriptProcessor(4096, 1, 1);
        const silentSink = this.inputCtx.createGain();
        silentSink.gain.value = 0;

        source.connect(processor);
        processor.connect(silentSink);
        silentSink.connect(this.inputCtx.destination);

        this.sourceNode = source;
        this.processor = processor;
        this.silentSink = silentSink;

        processor.onaudioprocess = (ev) => {
          if (!this.active || this.muted || ws.readyState !== WebSocket.OPEN) {
            this.callbacks.onLevelChange?.(0);
            return;
          }
          // Backpressure guard so upstream mic never clogs downlink AI voice
          if (ws.bufferedAmount > 64 * 1024) return;

          const inputData = ev.inputBuffer.getChannelData(0);
          let sumSq = 0;
          for (let i = 0; i < inputData.length; i += 8) {
            sumSq += inputData[i] * inputData[i];
          }
          const rms = Math.min(1, Math.sqrt(sumSq / (inputData.length / 8)) * 6);
          this.callbacks.onLevelChange?.(rms);

          const pcmBytes = this.resampler.process(
            inputData,
            ev.inputBuffer.sampleRate,
            INPUT_SAMPLE_RATE
          );
          if (pcmBytes.byteLength > 0) {
            ws.send(JSON.stringify({ type: 'audio', data: bytesToBase64(pcmBytes) }));
          }
        };
      } catch {
        this.callbacks.onError?.('Mic stream setup failed.');
        this.stop();
      }
    };

    ws.onmessage = (event) => {
      if (!this.active) return;
      let msg: any;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'ready') {
        this.callbacks.onStateChange?.('live');
      } else if (msg.type === 'audio' && msg.data) {
        this.scheduleAudio(msg.data, msg.sampleRate);
      } else if (msg.type === 'userText' && msg.text) {
        this.callbacks.onUserText?.(msg.text);
      } else if (msg.type === 'aiText' && msg.text) {
        this.callbacks.onAiText?.(msg.text);
      } else if (msg.type === 'interrupted') {
        this.stopPlayback(false);
        this.callbacks.onInterrupted?.();
      } else if (msg.type === 'turnComplete') {
        this.pendingByte = null;
        this.callbacks.onTurnComplete?.();
      } else if (msg.type === 'error') {
        this.callbacks.onError?.(msg.error || 'Live connection error.');
      } else if (msg.type === 'closed') {
        this.stop();
      }
    };

    ws.onerror = () => {
      if (!this.active) return;
      this.callbacks.onStateChange?.('error');
      this.callbacks.onError?.('Live connection drop ho gaya — dubara tap karo.');
    };

    ws.onclose = () => {
      if (!this.active) return;
      this.stop();
    };
  }

  stop() {
    const wasActive = this.active;
    this.active = false;
    this.muted = false;
    this.callbacks.onLevelChange?.(0);
    this.stopPlayback(true);
    this.resampler.reset();

    if (this.processor) {
      this.processor.onaudioprocess = null;
      try {
        this.processor.disconnect();
      } catch {
        // ignore
      }
      this.processor = null;
    }
    if (this.silentSink) {
      try {
        this.silentSink.disconnect();
      } catch {
        // ignore
      }
      this.silentSink = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) {
        try {
          sock.close();
        } catch {
          // ignore
        }
      }
    }
    if (this.outputGain) {
      try {
        this.outputGain.disconnect();
      } catch {
        // ignore
      }
      this.outputGain = null;
    }
    if (this.compressor) {
      try {
        this.compressor.disconnect();
      } catch {
        // ignore
      }
      this.compressor = null;
    }
    if (this.inputCtx && this.inputCtx.state !== 'closed') {
      this.inputCtx.close().catch(() => {});
    }
    this.inputCtx = null;
    if (this.outputCtx && this.outputCtx.state !== 'closed') {
      this.outputCtx.close().catch(() => {});
    }
    this.outputCtx = null;

    if (wasActive) {
      this.callbacks.onStateChange?.('closed');
    }
  }
}
