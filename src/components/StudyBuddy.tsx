import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  Headphones,
  Mic,
  Send,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { streamAssistantReply, type ChatTurn } from '../services/assistantClient';

export const ASSISTANT_NAME = 'Gemini';

const GeminiSparkIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M12 1.5C12.35 7.45 16.55 11.65 22.5 12C16.55 12.35 12.35 16.55 12 22.5C11.65 16.55 7.45 12.35 1.5 12C7.45 11.65 11.65 7.45 12 1.5Z" />
  </svg>
);

type Status = 'idle' | 'listening' | 'thinking' | 'speaking';

interface Msg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** Local-only messages (greeting, errors) are never sent to the AI. */
  local?: boolean;
}

export interface PageContext {
  imageB64: string;
  pageNumber: number;
}

interface StudyBuddyProps {
  fileName: string;
  /** Renders the page the student is currently reading so the AI can see it. */
  getPageContext: () => Promise<PageContext | null>;
  /** True when the bottom annotation dock is visible, so the orb sits above it. */
  hasDock: boolean;
}

const QUICK_ACTIONS: { label: string; prompt: string }[] = [
  {
    label: '📄 Page samjhao',
    prompt:
      'Is page par kya chal raha hai? Simple Hinglish me samjhao aur important formulas bhi batao.',
  },
  {
    label: '✍️ Step-by-step solve',
    prompt: 'Is page ka question step-by-step solve karo, JEE Mains level pe. Final answer clearly batana.',
  },
  {
    label: '⚡ Formulas & tricks',
    prompt:
      'Is topic ke sabse important formulas aur JEE Mains ke shortcuts/tricks batao, jo exam me time bachayein.',
  },
  {
    label: '🎯 Practice question',
    prompt:
      'Is concept par ek JEE Mains level ka practice question do. Solution abhi mat batana, main try karunga.',
  },
];

const GREETING =
  'Hii! Main Gemini hu 😊 Tumhari study buddy. Is page se kuch bhi doubt ho to pucho, bol ke ya likh ke. Physics, Chemistry, Maths, sab me help karungi!';

const SpeechRecognitionCtor: any =
  typeof window !== 'undefined'
    ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    : undefined;

// ---------- speech helpers ----------

function speakable(text: string): string {
  return text
    .replace(/[\p{Extended_Pictographic}\uFE0F]/gu, '')
    .replace(/\*\*|__|`|^#+\s?/gm, '')
    .replace(/\*/g, '')
    .replace(/×/g, ' times ')
    .replace(/÷/g, ' divided by ')
    .replace(/√/g, ' root of ')
    .replace(/²/g, ' squared ')
    .replace(/³/g, ' cubed ')
    .replace(/Δ/g, ' delta ')
    .replace(/θ/g, ' theta ')
    .replace(/π/g, ' pi ')
    .replace(/μ/g, ' mu ')
    .replace(/λ/g, ' lambda ')
    .replace(/ω/g, ' omega ')
    .replace(/→/g, ' gives ')
    .replace(/\^/g, ' power ')
    .replace(/\s=\s/g, ' equals ')
    .replace(/\s\+\s/g, ' plus ')
    .replace(/\s[-−]\s/g, ' minus ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Returns the part of `text` (from `from`) that ends at a sentence boundary, so speech can start early. */
function takeSpeakable(text: string, from: number, final: boolean) {
  const slice = text.slice(from);
  if (final) return { chunk: slice, next: text.length };
  const re = /[.!?।]+["')\]]*\s|\n/g;
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(slice))) last = m.index + m[0].length;
  if (last <= 0) return { chunk: '', next: from };
  return { chunk: slice.slice(0, last), next: from + last };
}

function pickVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !window.speechSynthesis) return null;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return null;
  const hindiHint = /hi-in|hindi|neerja|kalpana|lekha|swara/i;
  const femaleHint = /female|google|samantha|zira/i;

  const byLang = (prefix: string) => voices.filter((v) => v.lang.replace('_', '-').toLowerCase().startsWith(prefix));
  
  // Try Hindi voices first
  const hindiVoices = byLang('hi');
  if (hindiVoices.length) {
    return hindiVoices.find((v) => hindiHint.test(v.name) || femaleHint.test(v.name)) || hindiVoices[0];
  }

  // Try Indian English next
  const indianVoices = byLang('en-in');
  if (indianVoices.length) {
    return indianVoices.find((v) => femaleHint.test(v.name)) || indianVoices[0];
  }

  for (const prefix of ['en']) {
    const list = byLang(prefix);
    if (list.length) return list.find((v) => femaleHint.test(v.name)) || list[0];
  }
  return voices[0];
}

/** Renders **bold** and keeps line breaks; everything else stays plain text. */
function renderRich(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
      <strong key={i}>{part.slice(2, -2)}</strong>
    ) : (
      <React.Fragment key={i}>{part.replace(/\*/g, '')}</React.Fragment>
    )
  );
}

const uid = () => `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

// ---------- component ----------

export const StudyBuddy: React.FC<StudyBuddyProps> = ({ fileName, getPageContext, hasDock }) => {
  const [open, setOpen] = useState(false);
  const [faded, setFaded] = useState(false);
  const [status, setStatus] = useState<Status>('idle');
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [interim, setInterim] = useState('');
  const [usePage, setUsePage] = useState(true);
  const [voiceReply, setVoiceReply] = useState(true);
  const [handsFree, setHandsFree] = useState(false);
  const [lang, setLang] = useState<'en-IN' | 'hi-IN'>('hi-IN');

  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recRef = useRef<any>(null);
  const fadeTimerRef = useRef(0);
  const inputFocusedRef = useRef(false);
  const emptyListensRef = useRef(0);

  // Speech queue bookkeeping
  const speakingCountRef = useRef(0);
  const speechGenRef = useRef(0);
  const streamDoneRef = useRef(true);

  // Latest values for use inside long-lived callbacks (speech events, key handlers)
  const messagesRef = useRef<Msg[]>([]);
  messagesRef.current = messages;
  const statusRef = useRef<Status>('idle');
  statusRef.current = status;
  const settingsRef = useRef({ usePage, voiceReply, handsFree, lang, open });
  settingsRef.current = { usePage, voiceReply, handsFree, lang, open };
  const sendRef = useRef<(text: string) => void>(() => {});
  const startListeningRef = useRef<() => void>(() => {});

  // ----- fade out when not used -----
  const poke = useCallback(() => {
    setFaded(false);
    window.clearTimeout(fadeTimerRef.current);
    fadeTimerRef.current = window.setTimeout(() => {
      if (statusRef.current === 'idle' && !inputFocusedRef.current) setFaded(true);
    }, 30000);
  }, []);

  useEffect(() => {
    poke();
    return () => window.clearTimeout(fadeTimerRef.current);
  }, [poke, status, open, messages.length]);

  // ----- speech output (sequential queue + shared AudioContext) -----
  const sharedAudioCtxRef = useRef<AudioContext | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const speechQueueRef = useRef<string[]>([]);
  const speechWorkerRunningRef = useRef(false);

  const getAudioCtx = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtxRef.current || sharedAudioCtxRef.current.state === 'closed') {
      sharedAudioCtxRef.current = new AudioCtx();
    }
    return sharedAudioCtxRef.current;
  }, []);

  const unlockAudio = useCallback(() => {
    try {
      const ctx = getAudioCtx();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume();
      }
    } catch {
      // ignore
    }
  }, [getAudioCtx]);

  const cancelSpeech = useCallback(() => {
    speechQueueRef.current = [];
    speakingCountRef.current = 0;
    speechGenRef.current += 1; // late events from cancelled utterances are ignored
    speechWorkerRunningRef.current = false;
    try {
      ttsAbortRef.current?.abort();
    } catch {
      // ignore
    }
    ttsAbortRef.current = null;
    try {
      activeSourceRef.current?.stop();
    } catch {
      // ignore
    }
    activeSourceRef.current = null;
    if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
  }, []);

  const finishIfDone = useCallback(() => {
    if (!streamDoneRef.current || speakingCountRef.current > 0) return;
    setStatus((s) => (s === 'speaking' || s === 'thinking' ? 'idle' : s));
    const st = settingsRef.current;
    if (st.handsFree && st.open && st.voiceReply) {
      window.setTimeout(() => startListeningRef.current(), 350);
    }
  }, []);

  const playBrowserFallback = useCallback((clean: string, gen: number): Promise<void> => {
    return new Promise((resolve) => {
      if (gen !== speechGenRef.current || typeof window === 'undefined' || !window.speechSynthesis) {
        resolve();
        return;
      }
      const utter = new SpeechSynthesisUtterance(clean);
      const voice = pickVoice();
      if (voice) {
        utter.voice = voice;
        utter.lang = voice.lang;
      } else {
        utter.lang = 'hi-IN';
      }
      utter.rate = 1.0;
      utter.pitch = 1.0;
      const finish = () => resolve();
      utter.onend = finish;
      utter.onerror = finish;
      window.speechSynthesis.speak(utter);
    });
  }, []);

  const drainSpeechQueue = useCallback(async () => {
    if (speechWorkerRunningRef.current) return;
    speechWorkerRunningRef.current = true;
    const gen = speechGenRef.current;

    try {
      while (speechQueueRef.current.length > 0 && gen === speechGenRef.current) {
        // Batch queued sentences together (up to 700 chars) to keep speech smooth & cut API calls
        let batch = speechQueueRef.current.shift()!;
        while (
          speechQueueRef.current.length > 0 &&
          batch.length + 1 + speechQueueRef.current[0].length <= 700
        ) {
          batch += ' ' + speechQueueRef.current.shift()!;
        }
        speakingCountRef.current = Math.max(1, speechQueueRef.current.length + 1);
        setStatus('speaking');

        try {
          const controller = new AbortController();
          ttsAbortRef.current = controller;
          const timeoutId = window.setTimeout(() => controller.abort(), 14000);
          let res: Response;
          try {
            res = await fetch('/api/tts', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({ text: batch }),
            });
          } finally {
            window.clearTimeout(timeoutId);
          }
          if (ttsAbortRef.current === controller) ttsAbortRef.current = null;
          if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);

          const contentType = res.headers.get('content-type') || '';
          const arrayBuffer = await res.arrayBuffer();
          if (!arrayBuffer.byteLength || gen !== speechGenRef.current) continue;

          const ctx = getAudioCtx();
          if (!ctx) throw new Error('AudioContext unavailable');
          if (ctx.state === 'suspended') {
            await ctx.resume();
          }

          let audioBuffer: AudioBuffer;
          const head = new Uint8Array(arrayBuffer, 0, Math.min(4, arrayBuffer.byteLength));
          const isWav =
            contentType.includes('wav') ||
            (head.length === 4 &&
              head[0] === 0x52 && // R
              head[1] === 0x49 && // I
              head[2] === 0x46 && // F
              head[3] === 0x46); // F

          if (isWav) {
            audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
          } else {
            const sampleCount = Math.floor(arrayBuffer.byteLength / 2);
            const pcm16 = new Int16Array(arrayBuffer, 0, sampleCount);
            const float32 = new Float32Array(sampleCount);
            for (let i = 0; i < sampleCount; i++) {
              float32[i] = pcm16[i] / 32768.0;
            }
            audioBuffer = ctx.createBuffer(1, sampleCount, 24000);
            audioBuffer.getChannelData(0).set(float32);
          }

          if (gen !== speechGenRef.current) break;

          await new Promise<void>((resolve) => {
            const source = ctx.createBufferSource();
            source.buffer = audioBuffer;
            source.connect(ctx.destination);
            activeSourceRef.current = source;
            source.onended = () => {
              if (activeSourceRef.current === source) activeSourceRef.current = null;
              resolve();
            };
            source.start(0);
          });
        } catch (err: any) {
          if (gen !== speechGenRef.current || err?.name === 'AbortError') break;
          await playBrowserFallback(batch, gen);
        }
      }
    } finally {
      if (gen === speechGenRef.current) {
        speechWorkerRunningRef.current = false;
        speakingCountRef.current = 0;
        finishIfDone();
      }
    }
  }, [finishIfDone, getAudioCtx, playBrowserFallback]);

  const enqueueSpeech = useCallback(
    (chunk: string) => {
      const clean = speakable(chunk);
      if (!clean) return;
      speechQueueRef.current.push(clean);
      speakingCountRef.current += 1;
      void drainSpeechQueue();
    },
    [drainSpeechQueue]
  );

  const killRecognition = useCallback(() => {
    const r = recRef.current;
    if (!r) return;
    r.onend = null;
    r.onresult = null;
    r.onerror = null;
    try {
      r.abort();
    } catch {
      // ignore
    }
    recRef.current = null;
  }, []);

  // ----- sending a message -----
  const send = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;

      unlockAudio();
      killRecognition();
      cancelSpeech();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const userMsg: Msg = { id: uid(), role: 'user', text };
      const botId = uid();
      const history: ChatTurn[] = [...messagesRef.current.filter((m) => !m.local), userMsg].map((m) => ({
        role: m.role,
        text: m.text,
      }));
      setMessages((prev) => [...prev, userMsg, { id: botId, role: 'assistant', text: '' }]);
      setInput('');
      setInterim('');
      setStatus('thinking');
      streamDoneRef.current = false;

      const st = settingsRef.current;
      let pageCtx: PageContext | null = null;
      if (st.usePage) {
        try {
          pageCtx = await getPageContext();
        } catch {
          pageCtx = null;
        }
      }
      if (controller.signal.aborted) return;

      let spokenFrom = 0;
      const updateBot = (full: string) =>
        setMessages((prev) => prev.map((m) => (m.id === botId ? { ...m, text: full } : m)));

      try {
        const full = await streamAssistantReply({
          messages: history,
          pageImage: pageCtx?.imageB64 ?? null,
          pageNumber: pageCtx?.pageNumber ?? null,
          fileName,
          signal: controller.signal,
          onText: (partial) => {
            updateBot(partial);
            if (settingsRef.current.voiceReply) {
              const { chunk, next } = takeSpeakable(partial, spokenFrom, false);
              if (chunk) {
                spokenFrom = next;
                enqueueSpeech(chunk);
              }
            }
          },
        });
        if (controller.signal.aborted) return;
        if (settingsRef.current.voiceReply) {
          const { chunk } = takeSpeakable(full, spokenFrom, true);
          if (chunk.trim()) enqueueSpeech(chunk);
        }
        streamDoneRef.current = true;
        finishIfDone();
      } catch (err) {
        if (controller.signal.aborted) return;
        streamDoneRef.current = true;
        const offline = typeof navigator !== 'undefined' && !navigator.onLine;
        const message = offline
          ? 'Internet nahi hai 😕 Gemini ko online hona padta hai. Net on karke dobara try karo.'
          : err instanceof Error && err.message
            ? err.message
            : 'Kuch gadbad ho gayi. Dobara try karo.';
        setMessages((prev) =>
          prev.map((m) => (m.id === botId ? { ...m, text: message, local: true } : m))
        );
        setStatus('idle');
      }
    },
    [cancelSpeech, enqueueSpeech, fileName, finishIfDone, getPageContext, killRecognition]
  );
  sendRef.current = send;

  // ----- listening -----
  const stopListening = useCallback(() => {
    try {
      recRef.current?.stop?.();
    } catch {
      // ignore
    }
  }, []);

  const startListening = useCallback(() => {
    if (!SpeechRecognitionCtor) {
      setMessages((prev) => [
        ...prev,
        {
          id: uid(),
          role: 'assistant',
          local: true,
          text: 'Is browser me voice input support nahi hai. Chrome use karo ya neeche likh ke pucho.',
        },
      ]);
      setOpen(true);
      return;
    }
    if (recRef.current) return;
    setOpen(true);
    unlockAudio();
    cancelSpeech();
    abortRef.current?.abort();

    const rec = new SpeechRecognitionCtor();
    rec.lang = settingsRef.current.lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';

    rec.onstart = () => setStatus('listening');
    rec.onresult = (e: any) => {
      let interimText = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += `${r[0].transcript} `;
        else interimText += r[0].transcript;
      }
      setInterim(`${finalText}${interimText}`.trim());
    };
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        setHandsFree(false);
        setMessages((prev) => [
          ...prev,
          {
            id: uid(),
            role: 'assistant',
            local: true,
            text: 'Mic ki permission chahiye 🎤 Browser me mic allow karo, phir dobara try karo.',
          },
        ]);
      }
    };
    rec.onend = () => {
      recRef.current = null;
      setInterim('');
      const heard = finalText.trim();
      if (heard) {
        emptyListensRef.current = 0;
        sendRef.current(heard);
      } else {
        setStatus('idle');
        // In hands-free mode keep listening, but give up after a few silent rounds
        emptyListensRef.current += 1;
        if (settingsRef.current.handsFree && emptyListensRef.current < 3) {
          window.setTimeout(() => startListeningRef.current(), 300);
        } else {
          emptyListensRef.current = 0;
        }
      }
    };

    recRef.current = rec;
    try {
      rec.start();
    } catch {
      recRef.current = null;
      setStatus('idle');
    }
  }, [cancelSpeech]);
  startListeningRef.current = startListening;

  const stopEverything = useCallback(() => {
    abortRef.current?.abort();
    cancelSpeech();
    streamDoneRef.current = true;
    killRecognition();
    setInterim('');
    setStatus('idle');
  }, [cancelSpeech, killRecognition]);

  const closePanel = useCallback(() => {
    stopEverything();
    setHandsFree(false);
    setOpen(false);
  }, [stopEverything]);

  const toggleOpen = useCallback(() => {
    if (settingsRef.current.open) closePanel();
    else setOpen(true);
  }, [closePanel]);

  // Greeting on first open
  useEffect(() => {
    if (open && messagesRef.current.length === 0) {
      setMessages([{ id: uid(), role: 'assistant', text: GREETING, local: true }]);
    }
  }, [open]);

  // Auto-scroll chat
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, interim, open]);

  // Stop everything when the viewer closes
  useEffect(
    () => () => {
      abortRef.current?.abort();
      speechQueueRef.current = [];
      speechGenRef.current += 1;
      try {
        ttsAbortRef.current?.abort();
      } catch {
        // ignore
      }
      try {
        activeSourceRef.current?.stop();
      } catch {
        // ignore
      }
      try {
        void sharedAudioCtxRef.current?.close();
      } catch {
        // ignore
      }
      if (window.speechSynthesis) window.speechSynthesis.cancel();
      const r = recRef.current;
      if (r) {
        r.onend = null;
        try {
          r.abort();
        } catch {
          // ignore
        }
      }
    },
    []
  );

  // ----- keyboard shortcuts: A = open/close, M = mic, Esc = close / stop -----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        if (settingsRef.current.open) {
          if (statusRef.current !== 'idle') stopEverything();
          else closePanel();
        }
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === 'a') {
        e.preventDefault();
        toggleOpen();
        poke();
      } else if (k === 'm') {
        e.preventDefault();
        if (recRef.current) stopListening();
        else startListening();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closePanel, poke, startListening, stopEverything, stopListening, toggleOpen]);

  const statusLabel =
    status === 'listening'
      ? 'Sun rahi hu… 👂'
      : status === 'thinking'
        ? 'Soch rahi hu… 🤔'
        : status === 'speaking'
          ? 'Bol rahi hu… 🗣️'
          : 'Online hu 🙂';

  const busy = status !== 'idle';

  const orbPosition = hasDock ? 'bottom-24' : 'bottom-6';
  const panelPosition = hasDock ? 'bottom-44' : 'bottom-24';

  const iconBtn =
    'p-1.5 rounded-lg transition-colors min-w-[30px] min-h-[30px] flex items-center justify-center';

  return (
    <>
      {open && (
        <div
          onPointerDown={poke}
          onPointerEnter={poke}
          onFocus={poke}
          className={`fixed right-3 ${panelPosition} z-[45] w-[min(94vw,400px)] h-[min(62vh,540px)] flex flex-col rounded-3xl border border-slate-200 dark:border-zinc-700 bg-white/95 dark:bg-[#15151A]/95 backdrop-blur-xl shadow-2xl overflow-hidden transition-opacity duration-700 ${
            faded ? 'opacity-35' : 'opacity-100'
          }`}
        >
          {/* Header */}
          <div className="flex items-center gap-2 px-3 py-2.5 border-b border-slate-200 dark:border-zinc-800">
            <div className="w-9 h-9 rounded-full bg-gradient-to-br from-blue-500 via-indigo-500 to-fuchsia-500 flex items-center justify-center shrink-0 shadow">
              <GeminiSparkIcon className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold leading-tight">{ASSISTANT_NAME}</p>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">{statusLabel}</p>
            </div>
            <button
              type="button"
              onClick={() => setUsePage((v) => !v)}
              title={usePage ? 'Page dekh rahi hu (tap to turn off)' : 'Page nahi dekh rahi (tap to turn on)'}
              aria-label="Toggle page context"
              className={`${iconBtn} ${
                usePage ? 'bg-sky-500/15 text-sky-500' : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              {usePage ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => {
                setVoiceReply((v) => {
                  if (v) {
                    cancelSpeech();
                    setHandsFree(false);
                  }
                  return !v;
                });
              }}
              title={voiceReply ? 'Voice reply on' : 'Voice reply off'}
              aria-label="Toggle voice reply"
              className={`${iconBtn} ${
                voiceReply ? 'bg-sky-500/15 text-sky-500' : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              {voiceReply ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !handsFree;
                setHandsFree(next);
                if (next) {
                  setVoiceReply(true);
                  if (!busy) startListening();
                } else {
                  stopEverything();
                }
              }}
              title="Hands-free: bolo, suno, phir bolo"
              aria-label="Toggle hands-free conversation"
              className={`${iconBtn} ${
                handsFree ? 'bg-emerald-500/15 text-emerald-500' : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              <Headphones className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setLang((l) => (l === 'en-IN' ? 'hi-IN' : 'en-IN'))}
              title="Mic language: English-India / Hindi"
              aria-label="Toggle mic language"
              className={`${iconBtn} text-[11px] font-semibold text-slate-600 dark:text-zinc-300`}
            >
              {lang === 'en-IN' ? 'EN' : 'हि'}
            </button>
            <button
              type="button"
              onClick={() => {
                stopEverything();
                setMessages([{ id: uid(), role: 'assistant', text: GREETING, local: true }]);
              }}
              title="Chat saaf karo"
              aria-label="Clear chat"
              className={`${iconBtn} text-slate-500 dark:text-zinc-400`}
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={closePanel}
              aria-label="Close assistant"
              className={`${iconBtn} text-slate-500 dark:text-zinc-400`}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Messages */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-3 space-y-2.5 overscroll-contain">
            {messages.map((m) => (
              <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[88%] rounded-2xl px-3 py-2 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words ${
                    m.role === 'user'
                      ? 'bg-sky-500 text-white rounded-br-md'
                      : 'bg-slate-100 dark:bg-zinc-800 text-slate-800 dark:text-zinc-100 rounded-bl-md'
                  }`}
                >
                  {m.text ? (
                    renderRich(m.text)
                  ) : (
                    <span className="inline-flex gap-1 py-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce" />
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce [animation-delay:120ms]" />
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce [animation-delay:240ms]" />
                    </span>
                  )}
                </div>
              </div>
            ))}
            {interim && (
              <div className="flex justify-end">
                <div className="max-w-[88%] rounded-2xl rounded-br-md px-3 py-2 text-[13.5px] bg-sky-500/40 text-slate-800 dark:text-white italic">
                  {interim}
                </div>
              </div>
            )}
          </div>

          {/* Quick actions */}
          <div className="flex gap-1.5 overflow-x-auto px-3 pb-2 pt-1 [scrollbar-width:none]">
            {QUICK_ACTIONS.map((q) => (
              <button
                key={q.label}
                type="button"
                disabled={busy}
                onClick={() => send(q.prompt)}
                className="shrink-0 px-3 py-1.5 rounded-full text-xs font-medium bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200 hover:bg-sky-500/15 hover:text-sky-600 dark:hover:text-sky-400 disabled:opacity-40 transition-colors whitespace-nowrap"
              >
                {q.label}
              </button>
            ))}
          </div>

          {/* Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            className="flex items-center gap-2 px-3 pb-3"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onFocus={() => {
                inputFocusedRef.current = true;
                poke();
              }}
              onBlur={() => {
                inputFocusedRef.current = false;
                poke();
              }}
              placeholder="Doubt likho ya mic dabao…"
              className="flex-1 min-w-0 rounded-full border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
            {busy ? (
              <button
                type="button"
                onClick={stopEverything}
                aria-label="Stop"
                className="w-10 h-10 rounded-full bg-rose-500 text-white flex items-center justify-center shrink-0"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            ) : input.trim() ? (
              <button
                type="submit"
                aria-label="Send"
                className="w-10 h-10 rounded-full bg-sky-500 text-white flex items-center justify-center shrink-0"
              >
                <Send className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={startListening}
                aria-label="Speak"
                className="w-10 h-10 rounded-full bg-gradient-to-br from-fuchsia-500 to-sky-500 text-white flex items-center justify-center shrink-0 shadow"
              >
                <Mic className="w-4.5 h-4.5" />
              </button>
            )}
          </form>
          <p className="hidden text-[10px] text-center text-slate-400 dark:text-zinc-500 pb-2 -mt-1">
            Shortcuts: A open/close · M mic · Esc stop
          </p>
        </div>
      )}

      {/* Floating Gemini orb */}
      <button
        type="button"
        onClick={() => {
          unlockAudio();
          if (!open) setOpen(true);
          else if (status === 'speaking') stopEverything();
          else toggleOpen();
          poke();
        }}
        onPointerEnter={poke}
        aria-label={open ? 'Close study buddy' : `Ask ${ASSISTANT_NAME}`}
        title={`${ASSISTANT_NAME} (press A)`}
        className={`fixed right-3 ${orbPosition} z-[46] w-14 h-14 rounded-full flex items-center justify-center text-white shadow-xl transition-all duration-700 ${
          faded ? 'opacity-25 scale-90' : 'opacity-100 scale-100'
        }`}
      >
        <span
          className={`absolute inset-0 rounded-full bg-gradient-to-br from-blue-500 via-indigo-500 to-fuchsia-500 ${
            status === 'thinking' ? 'animate-pulse' : ''
          }`}
        />
        {status === 'listening' && (
          <span className="absolute -inset-1.5 rounded-full border-2 border-emerald-400 animate-ping" />
        )}
        {status === 'speaking' && (
          <span className="absolute -inset-1.5 rounded-full border-2 border-sky-300 animate-pulse" />
        )}
        <span className="relative">
          {status === 'listening' ? (
            <Mic className="w-6 h-6" />
          ) : (
            <GeminiSparkIcon className="w-7 h-7" />
          )}
        </span>
      </button>
    </>
  );
};
