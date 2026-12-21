/**
 * High-fidelity Web/HTML Audio player for Gemini TTS (/api/tts).
 * - Exact pitch-preserved playback speed (0.75x, 1x, 1.25x, 1.5x, 2x) via RIFF/WAV + HTMLAudioElement
 *   so 2x voice sounds sharp, natural, and human with zero chipmunk pitch shift!
 * - Instant mid-sentence speed switching when the user changes pace
 * - Seamless Web Audio DynamicsCompressor fallback if HTMLAudio autoplay is blocked
 * - Zero robotic browser speechSynthesis fallback
 */

const DEFAULT_SAMPLE_RATE = 24000;
const INITIAL_CUSHION_SEC = 0.08;
const FADE_IN_SAMPLES = 96; // 4ms @ 24kHz
const FADE_OUT_MS = 20;

export interface VoiceQueueCallbacks {
  onSpeakingChange?: (speaking: boolean) => void;
  onTextStart?: (text: string) => void;
  onError?: (err: Error) => void;
}

interface PendingClip {
  id: number;
  text: string;
  gen: number;
  abort: AbortController;
  onReady?: (durationSec: number) => void;
}

/** Wraps headerless 16-bit LE mono PCM in a standard 44-byte RIFF/WAVE Blob for pitch-preserved playback. */
function pcmToWavBlob(pcmBytes: Uint8Array, sampleRate: number): Blob {
  const usableLen = pcmBytes.byteLength - (pcmBytes.byteLength % 2);
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + usableLen, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, usableLen, true);

  const aligned = new Uint8Array(usableLen);
  aligned.set(pcmBytes.subarray(0, usableLen));
  return new Blob([header, aligned], { type: 'audio/wav' });
}

function applyPreservesPitch(el: HTMLAudioElement) {
  el.preservesPitch = true;
  (el as any).webkitPreservesPitch = true;
  (el as any).mozPreservesPitch = true;
}

export class GeminiVoicePlayer {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private activeAudioEl: HTMLAudioElement | null = null;
  private activeBlobUrl: string | null = null;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private queue: PendingClip[] = [];
  private fetching = false;
  private playingHtml = false;
  private gen = 0;
  private nextId = 1;
  private speaking = false;
  private pace = 2;
  private callbacks: VoiceQueueCallbacks = {};
  private idleCheckTimer = 0;
  private fadeTimer = 0;

  setCallbacks(cb: VoiceQueueCallbacks) {
    this.callbacks = cb;
  }

  setPace(pace: number) {
    const clamped = Math.min(2, Math.max(0.75, Number.isFinite(pace) ? pace : 2));
    this.pace = clamped;
    // Live-update speed immediately if a clip is already playing
    if (this.activeAudioEl) {
      applyPreservesPitch(this.activeAudioEl);
      this.activeAudioEl.playbackRate = clamped;
    }
  }

  private ensureAudioGraph(ctx: AudioContext): GainNode {
    if (!this.compressor) {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-14, ctx.currentTime);
      comp.knee.setValueAtTime(20, ctx.currentTime);
      comp.ratio.setValueAtTime(3, ctx.currentTime);
      comp.attack.setValueAtTime(0.005, ctx.currentTime);
      comp.release.setValueAtTime(0.14, ctx.currentTime);
      comp.connect(ctx.destination);
      this.compressor = comp;
    }
    if (!this.gainNode) {
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(1, ctx.currentTime);
      gain.connect(this.compressor);
      this.gainNode = gain;
    }
    return this.gainNode;
  }

  /** Must be called inside a user gesture (click/submit/touch) so mobile browsers allow audio. */
  unlock() {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioCtx) {
      if (!this.ctx || this.ctx.state === 'closed') {
        try {
          this.ctx = new AudioCtx({ latencyHint: 'playback' });
        } catch {
          this.ctx = new AudioCtx();
        }
        this.gainNode = null;
        this.compressor = null;
        this.ensureAudioGraph(this.ctx);
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }
  }

  isSpeaking() {
    return (
      this.speaking ||
      this.fetching ||
      this.playingHtml ||
      this.queue.length > 0 ||
      this.activeSources.size > 0
    );
  }

  enqueue(text: string, onReady?: (durationSec: number) => void) {
    const clean = text.trim();
    if (!clean) return;
    this.unlock();
    const clip: PendingClip = {
      id: this.nextId++,
      text: clean,
      gen: this.gen,
      abort: new AbortController(),
      onReady,
    };
    this.queue.push(clip);
    void this.pump();
  }

  private cleanupHtmlAudio() {
    if (this.activeAudioEl) {
      this.activeAudioEl.onended = null;
      this.activeAudioEl.onerror = null;
      try {
        this.activeAudioEl.pause();
        this.activeAudioEl.removeAttribute('src');
        this.activeAudioEl.load();
      } catch {
        // ignore
      }
      this.activeAudioEl = null;
    }
    if (this.activeBlobUrl) {
      URL.revokeObjectURL(this.activeBlobUrl);
      this.activeBlobUrl = null;
    }
    this.playingHtml = false;
  }

  cancel() {
    this.gen += 1;
    window.clearTimeout(this.idleCheckTimer);
    window.clearTimeout(this.fadeTimer);
    for (const clip of this.queue) {
      clip.abort.abort();
    }
    this.queue = [];
    this.fetching = false;
    this.cleanupHtmlAudio();

    const toStop = Array.from(this.activeSources);
    this.activeSources.clear();
    const ctx = this.ctx;
    const gain = this.gainNode;

    if (toStop.length === 0 || !ctx || !gain) {
      for (const src of toStop) {
        try {
          src.onended = null;
          src.stop();
        } catch {
          // ignore
        }
      }
      if (ctx) this.nextStartTime = ctx.currentTime;
      else this.nextStartTime = 0;
      this.setSpeaking(false);
      return;
    }

    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
    gain.gain.linearRampToValueAtTime(0.0001, now + FADE_OUT_MS / 1000);
    this.nextStartTime = now + FADE_OUT_MS / 1000 + 0.02;
    this.setSpeaking(false);

    this.fadeTimer = window.setTimeout(() => {
      for (const src of toStop) {
        try {
          src.onended = null;
          src.stop();
        } catch {
          // ignore
        }
      }
      if (this.ctx && this.gainNode && this.ctx.state !== 'closed') {
        const t = this.ctx.currentTime;
        this.gainNode.gain.cancelScheduledValues(t);
        this.gainNode.gain.setValueAtTime(1, t);
        if (this.activeSources.size === 0) this.nextStartTime = t;
      }
    }, FADE_OUT_MS + 10);
  }

  dispose() {
    this.cancel();
    if (this.gainNode) {
      try {
        this.gainNode.disconnect();
      } catch {
        // ignore
      }
      this.gainNode = null;
    }
    if (this.compressor) {
      try {
        this.compressor.disconnect();
      } catch {
        // ignore
      }
      this.compressor = null;
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }

  private setSpeaking(val: boolean) {
    if (this.speaking === val) return;
    this.speaking = val;
    this.callbacks.onSpeakingChange?.(val);
  }

  private checkIdleSoon() {
    window.clearTimeout(this.idleCheckTimer);
    if (
      !this.playingHtml &&
      this.activeSources.size === 0 &&
      !this.fetching &&
      this.queue.length === 0
    ) {
      this.setSpeaking(false);
      return;
    }
    this.idleCheckTimer = window.setTimeout(() => {
      if (
        !this.playingHtml &&
        this.activeSources.size === 0 &&
        !this.fetching &&
        this.queue.length === 0
      ) {
        this.setSpeaking(false);
      }
    }, 120);
  }

  /** Plays WAV Blob with native browser pitch-preserving speed (0.75x to 2x, zero chipmunk). */
  private playWithHtmlAudio(
    pcmBytes: Uint8Array,
    sampleRate: number,
    clipGen: number
  ): Promise<number> {
    return new Promise((resolve, reject) => {
      if (clipGen !== this.gen) {
        resolve(0);
        return;
      }
      const usableLen = pcmBytes.byteLength - (pcmBytes.byteLength % 2);
      const baseDurSec = Math.floor(usableLen / 2) / sampleRate;
      const effectiveDurSec = baseDurSec / this.pace;

      const blob = pcmToWavBlob(pcmBytes, sampleRate);
      const url = URL.createObjectURL(blob);
      const audio = new Audio();
      applyPreservesPitch(audio);
      audio.src = url;
      audio.playbackRate = this.pace;

      this.cleanupHtmlAudio();
      this.activeAudioEl = audio;
      this.activeBlobUrl = url;
      this.playingHtml = true;
      this.setSpeaking(true);

      let started = false;
      audio.onended = () => {
        if (this.activeAudioEl === audio) this.cleanupHtmlAudio();
        if (clipGen === this.gen) {
          this.checkIdleSoon();
          void this.pump();
        }
      };
      audio.onerror = () => {
        if (this.activeAudioEl === audio) this.cleanupHtmlAudio();
        if (!started) reject(new Error('HTMLAudio playback failed'));
        else if (clipGen === this.gen) {
          this.checkIdleSoon();
          void this.pump();
        }
      };

      audio
        .play()
        .then(() => {
          started = true;
          applyPreservesPitch(audio);
          audio.playbackRate = this.pace;
          resolve(effectiveDurSec);
        })
        .catch((err) => {
          if (this.activeAudioEl === audio) this.cleanupHtmlAudio();
          reject(err);
        });
    });
  }

  private scheduleWebAudioFallback(pcmBytes: Uint8Array, sampleRate: number, clipGen: number): number {
    if (clipGen !== this.gen) return 0;
    if (!this.ctx) this.unlock();
    const ctx = this.ctx;
    if (!ctx) return 0;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const usableLen = pcmBytes.byteLength - (pcmBytes.byteLength % 2);
    const sampleCount = Math.floor(usableLen / 2);
    if (sampleCount <= 0) return 0;

    const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);
    const audioBuffer = ctx.createBuffer(1, sampleCount, sampleRate);
    const channel = audioBuffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      const s = view.getInt16(i * 2, true) / 32768;
      channel[i] = s < -1 ? -1 : s > 1 ? 1 : s;
    }

    const fadeLen = Math.min(FADE_IN_SAMPLES, Math.floor(sampleCount / 4));
    for (let i = 0; i < fadeLen; i++) {
      const g = i / fadeLen;
      channel[i] *= g;
      channel[sampleCount - 1 - i] *= g;
    }

    const output = this.ensureAudioGraph(ctx);
    const now = ctx.currentTime;
    const isFresh = this.activeSources.size === 0 && this.nextStartTime <= now + 0.005;
    if (isFresh) {
      window.clearTimeout(this.fadeTimer);
      output.gain.cancelScheduledValues(now);
      output.gain.setValueAtTime(1, now);
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.playbackRate.value = this.pace;
    source.connect(output);

    const effectiveDur = audioBuffer.duration / this.pace;
    const startAt =
      this.nextStartTime > now + 0.01 ? this.nextStartTime + 0.05 : now + INITIAL_CUSHION_SEC;
    this.nextStartTime = startAt + effectiveDur;
    this.activeSources.add(source);
    this.setSpeaking(true);

    source.onended = () => {
      this.activeSources.delete(source);
      if (clipGen === this.gen) {
        this.checkIdleSoon();
      }
    };
    source.start(startAt);
    return effectiveDur;
  }

  private async pump() {
    if (this.fetching || this.playingHtml) return;
    const clip = this.queue.shift();
    if (!clip) {
      this.checkIdleSoon();
      return;
    }
    if (clip.gen !== this.gen) {
      void this.pump();
      return;
    }

    this.fetching = true;
    let triggeredStart = false;

    const fireStartOnce = (durationSec = 0) => {
      if (triggeredStart || clip.gen !== this.gen) return;
      triggeredStart = true;
      clip.onReady?.(durationSec);
      this.callbacks.onTextStart?.(clip.text);
    };

    const timeoutId = window.setTimeout(() => clip.abort.abort(), 25_000);
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: clip.abort.signal,
        body: JSON.stringify({ text: clip.text, pace: this.pace }),
      });

      if (!res.ok) {
        let msg = `TTS error (${res.status})`;
        try {
          const data = await res.json();
          if (data?.error) msg = data.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }

      const headerRate = Number(res.headers.get('x-tts-sample-rate'));
      const sampleRate =
        Number.isFinite(headerRate) && headerRate >= 8000 && headerRate <= 48000
          ? headerRate
          : DEFAULT_SAMPLE_RATE;

      const buf = new Uint8Array(await res.arrayBuffer());
      if (clip.gen === this.gen && buf.byteLength >= 2) {
        try {
          const durSec = await this.playWithHtmlAudio(buf, sampleRate, clip.gen);
          fireStartOnce(durSec);
        } catch {
          const durSec = this.scheduleWebAudioFallback(buf, sampleRate, clip.gen);
          fireStartOnce(durSec);
        }
      }
    } catch (err) {
      if (!clip.abort.signal.aborted && clip.gen === this.gen) {
        console.warn('[GeminiVoicePlayer] clip failed:', err);
        clip.onReady?.(0);
        this.callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (!triggeredStart && clip.gen === this.gen) {
        clip.onReady?.(0);
      }
      if (clip.gen === this.gen) {
        this.fetching = false;
        if (!this.playingHtml) void this.pump();
      }
    }
  }
}
