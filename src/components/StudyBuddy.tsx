import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Headphones,
  Mic,
  MicOff,
  MoreVertical,
  PhoneOff,
  Radio,
  Send,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import {
  streamAssistantReply,
  type AssistantMode,
  type ChatTurn,
} from '../services/assistantClient';
import { GeminiVoicePlayer } from '../services/voiceClient';
import { GeminiLiveClient } from '../services/liveClient';

export const ASSISTANT_NAME = 'Disha';

type Status = 'idle' | 'listening' | 'thinking' | 'speaking';

interface Msg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  mode?: AssistantMode;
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
  /** True when the bottom annotation dock is visible, so the overlay sits above it. */
  hasDock: boolean;
  /** True when the viewer reserves a dedicated right margin gutter so controls never cover the PDF page. */
  inGutter?: boolean;
  /** Incremented by parent buttons (header / horizontal rail) to open & wake AI immediately. */
  openSignal?: number;
}

/** Bold 4-point Gemini spark sign shared across the PDF viewer and floating orb. */
export const AiSparkIcon: React.FC<{ className?: string; variant?: 'gemini' | 'current' }> = ({
  className = 'w-5 h-5',
  variant = 'current',
}) => {
  const gradId = React.useId();
  return (
    <svg
      viewBox="0 0 24 24"
      fill={variant === 'gemini' ? `url(#${gradId})` : 'currentColor'}
      aria-hidden="true"
      className={className}
    >
      {variant === 'gemini' && (
        <defs>
          <linearGradient id={gradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#60A5FA" />
            <stop offset="48%" stopColor="#818CF8" />
            <stop offset="100%" stopColor="#C084FC" />
          </linearGradient>
        </defs>
      )}
      <path d="M12 1.8c.4 5.2 2.9 7.8 8.2 8.2.9.1 1.4.8 1.4 1.5s-.5 1.4-1.4 1.5c-5.3.4-7.8 3-8.2 8.2-.1.9-.7 1.4-1.5 1.4s-1.4-.5-1.5-1.4c-.4-5.2-2.9-7.8-8.2-8.2-.9-.1-1.4-.8-1.4-1.5s.5-1.4 1.4-1.5c5.3-.4 7.8-3 8.2-8.2.1-.9.7-1.4 1.5-1.4s1.4.5 1.5 1.4Z" />
    </svg>
  );
};

const ORB_POS_KEY = 'notes_gemini_orb_pos_v1';
const ORB_SIZE = 52;
const ORB_MARGIN = 10;

interface OrbPos {
  x: number;
  y: number;
}

function clampOrbPos(pos: OrbPos): OrbPos {
  if (typeof window === 'undefined') return pos;
  const maxX = Math.max(ORB_MARGIN, window.innerWidth - ORB_SIZE - ORB_MARGIN);
  const maxY = Math.max(ORB_MARGIN, window.innerHeight - ORB_SIZE - ORB_MARGIN);
  return {
    x: Math.min(maxX, Math.max(ORB_MARGIN, pos.x)),
    y: Math.min(maxY, Math.max(ORB_MARGIN, pos.y)),
  };
}

function loadOrbPos(): OrbPos | null {
  try {
    const raw = localStorage.getItem(ORB_POS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
      return clampOrbPos({ x: parsed.x, y: parsed.y });
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

const QUICK_ACTIONS: { label: string; prompt: string; preferredMode?: AssistantMode }[] = [
  {
    label: 'Explain',
    prompt: 'Is page ko simple Hinglish me samjhao aur key concepts highlight karo.',
    preferredMode: 'fast',
  },
  {
    label: 'Solve',
    prompt: 'Is page ka question step-by-step solve karo, JEE Mains level pe. Formula, Steps aur Answer clear dena.',
    preferredMode: 'strong',
  },
  {
    label: 'Formulas',
    prompt: 'Is page ke sabse important formulas aur quick JEE tricks batao.',
    preferredMode: 'fast',
  },
  {
    label: 'Trap check',
    prompt: 'Is topic me students kaunsi common mistakes ya JEE traps karte hain? Short me batao.',
    preferredMode: 'fast',
  },
  {
    label: 'Practice',
    prompt: 'Is concept par ek JEE Mains level ka practice question do. Solution abhi mat batana.',
    preferredMode: 'strong',
  },
];

const GREETING = 'Is page se kuch bhi pucho — bol ke ya likh ke.';
const PACE_OPTIONS = [0.75, 1, 1.25, 1.5, 2] as const;
type VoicePace = (typeof PACE_OPTIONS)[number];
const PACE_STORAGE_KEY = 'notes_eclipse_voice_pace_v2';

function loadSavedPace(): VoicePace {
  try {
    const raw = Number(localStorage.getItem(PACE_STORAGE_KEY));
    if (PACE_OPTIONS.includes(raw as VoicePace)) return raw as VoicePace;
  } catch {
    // ignore storage errors
  }
  return 2;
}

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

// Smart 2-clip narration splitter:
// - Clip 1 kicks off immediately on the first short sentence (~45-130 chars) so voice starts fast (~2.5-4s)
// - Clip 2 narrates the remainder (max ~240 chars) in the background while Clip 1 plays (zero gap, minimal quota)
function takeFirstSentence(text: string): { chunk: string; next: number } {
  const sentRe = /[.!?।]+["')\]]*\s|\n/g;
  let m: RegExpExecArray | null;
  while ((m = sentRe.exec(text))) {
    const end = m.index + m[0].length;
    if (end >= 32) return { chunk: text.slice(0, end), next: end };
  }
  if (text.length >= 110) {
    const ws = text.lastIndexOf(' ', 110);
    if (ws > 45) return { chunk: text.slice(0, ws + 1), next: ws + 1 };
  }
  return { chunk: '', next: 0 };
}

function clipForSpeech(text: string, maxChars: number): string {
  const raw = text.trim();
  if (raw.length <= maxChars) return raw;
  const cut = raw.slice(0, maxChars);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('\n'));
  if (stop > Math.floor(maxChars * 0.45)) return cut.slice(0, stop + 1);
  const ws = cut.lastIndexOf(' ');
  return ws > Math.floor(maxChars * 0.45) ? cut.slice(0, ws) : cut;
}

// ---------- formatting helpers ----------

function renderInlineBold(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
      <strong key={i} className="font-bold text-white">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <React.Fragment key={i}>{part.replace(/\*/g, '')}</React.Fragment>
    )
  );
}

function renderFormattedReply(text: string, streaming = false) {
  const lines = text.split('\n');
  return (
    <div className="space-y-1.5">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="h-1" />;

        if (/^answer\s*:/i.test(line)) {
          return (
            <div
              key={idx}
              className="mt-1.5 px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-400/35 text-emerald-200 font-semibold"
            >
              {renderInlineBold(line)}
            </div>
          );
        }
        if (/^formula\s*:/i.test(line)) {
          return (
            <div
              key={idx}
              className="px-3 py-1.5 rounded-xl bg-[#1A2947]/80 border border-[#5B8DEF]/40 text-[#BFDBFE] font-medium"
            >
              {renderInlineBold(line)}
            </div>
          );
        }
        if (/^(trap|trick|shortcut)\s*:/i.test(line)) {
          return (
            <div
              key={idx}
              className="px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-400/35 text-amber-200 font-medium"
            >
              {renderInlineBold(line)}
            </div>
          );
        }
        if (/^step\s+\d+\s*:/i.test(line)) {
          return (
            <p key={idx} className="pl-2.5 border-l-2 border-[#60A5FA]/70 text-zinc-100">
              {renderInlineBold(line)}
            </p>
          );
        }
        return (
          <p key={idx} className="text-zinc-100">
            {renderInlineBold(line)}
          </p>
        );
      })}
      {streaming && (
        <span className="inline-block w-1.5 h-4 align-middle ml-0.5 rounded-sm bg-[#60A5FA] animate-pulse" />
      )}
    </div>
  );
}

const uid = () => `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

/** Independent, movable floating Gemini dark-theme orb. */
const EclipseOrb: React.FC<{
  status: Status;
  open: boolean;
  faded: boolean;
  dragging: boolean;
  onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerEnter: () => void;
}> = ({ status, open, faded, dragging, onPointerDown, onPointerMove, onPointerUp, onPointerEnter }) => {
  const activeAnim = status === 'thinking' || status === 'listening' || status === 'speaking';
  return (
    <button
      type="button"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerEnter={onPointerEnter}
      aria-label={open ? 'Close Gemini overlay' : `Ask ${ASSISTANT_NAME} (drag to move)`}
      title={`${ASSISTANT_NAME} — Tap to talk · Drag to move`}
      className={`relative w-[52px] h-[52px] rounded-full overflow-hidden shadow-[0_10px_30px_rgba(0,0,0,0.65),0_0_20px_rgba(66,133,244,0.3)] ring-2 ring-[#5B8DEF]/80 transition-opacity duration-700 touch-none select-none hover:opacity-100 focus-visible:opacity-100 ${
        dragging ? 'cursor-grabbing scale-105 opacity-100' : 'cursor-grab active:scale-95'
      } ${faded && !dragging ? 'opacity-0' : 'opacity-100'}`}
    >
      {/* Deep Gemini dark base */}
      <span className="absolute inset-0 bg-gradient-to-br from-[#0B101D] via-[#0F172A] to-[#1A1333]" />

      {/* Gemini aurora rotating halo */}
      <span
        className={`absolute -inset-3 rounded-full blur-md opacity-75 ${
          activeAnim ? 'eclipse-orb-glow-fast' : 'eclipse-orb-glow'
        }`}
        style={{
          background:
            status === 'listening'
              ? 'conic-gradient(from 180deg, transparent 0deg, #10B981 120deg, #38BDF8 240deg, transparent 340deg)'
              : status === 'thinking'
                ? 'conic-gradient(from 180deg, #3B82F6 0deg, #8B5CF6 140deg, #EC4899 240deg, #60A5FA 360deg)'
                : 'conic-gradient(from 180deg, transparent 0deg, #3B82F6 120deg, #8B5CF6 230deg, #38BDF8 300deg, transparent 360deg)',
        }}
      />

      {/* Inner dark glass cap */}
      <span
        className="absolute inset-[2px] rounded-full"
        style={{
          background:
            'radial-gradient(circle at 35% 25%, rgba(30,41,59,0.95) 0%, rgba(15,23,42,0.97) 58%, rgba(11,16,29,0.99) 100%)',
        }}
      />

      {/* Crisp Gemini gradient spark sign when idle; mic/waveform when active */}
      <span className="relative z-10 w-full h-full flex items-center justify-center pointer-events-none">
        {status === 'listening' ? (
          <Mic className="w-6 h-6 text-emerald-400" strokeWidth={2.6} />
        ) : status === 'speaking' ? (
          <span className="flex items-end gap-0.5 h-4">
            <span className="w-1 h-2.5 rounded-full bg-[#60A5FA] animate-pulse" />
            <span className="w-1 h-4 rounded-full bg-[#818CF8] animate-pulse [animation-delay:120ms]" />
            <span className="w-1 h-2 rounded-full bg-[#C084FC] animate-pulse [animation-delay:240ms]" />
          </span>
        ) : (
          <AiSparkIcon className="w-7 h-7 drop-shadow-[0_0_8px_rgba(96,165,250,0.55)]" variant="gemini" />
        )}
      </span>
    </button>
  );
};

// ---------- main component ----------

export const StudyBuddy: React.FC<StudyBuddyProps> = ({
  fileName,
  getPageContext,
  hasDock,
  inGutter = false,
  openSignal = 0,
}) => {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [faded, setFaded] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [orbPos, setOrbPos] = useState<OrbPos | null>(loadOrbPos);
  const [isDraggingOrb, setIsDraggingOrb] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [interim, setInterim] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [mode, setMode] = useState<AssistantMode>('fast');
  const [usePage, setUsePage] = useState(true);
  const [voiceReply, setVoiceReply] = useState(true);
  const [voicePace, setVoicePace] = useState<VoicePace>(loadSavedPace);
  const [handsFree, setHandsFree] = useState(false);
  const [lang, setLang] = useState<'en-IN' | 'hi-IN'>('hi-IN');
  const [liveState, setLiveState] = useState<'off' | 'connecting' | 'live'>('off');
  const [liveMuted, setLiveMuted] = useState(false);
  const [liveLevel, setLiveLevel] = useState(0);
  const [liveUserText, setLiveUserText] = useState('');
  const [liveAiText, setLiveAiText] = useState('');

  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recRef = useRef<any>(null);
  const fadeTimerRef = useRef(0);
  const emptyListensRef = useRef(0);
  const voicePlayerRef = useRef<GeminiVoicePlayer | null>(null);
  const liveClientRef = useRef<GeminiLiveClient | null>(null);
  const liveUserBufRef = useRef('');
  const liveAiBufRef = useRef('');
  const typeTimerRef = useRef(0);
  const revealedTargetRef = useRef('');
  const revealedShownRef = useRef('');
  const activeBotIdRef = useRef<string | null>(null);
  const charsPerTickRef = useRef(2);
  const audioFallbackTimerRef = useRef(0);

  const streamDoneRef = useRef(true);
  const messagesRef = useRef<Msg[]>([]);
  messagesRef.current = messages;
  const statusRef = useRef<Status>('idle');
  statusRef.current = status;
  const settingsRef = useRef({ usePage, voiceReply, voicePace, handsFree, lang, open, mode });
  settingsRef.current = { usePage, voiceReply, voicePace, handsFree, lang, open, mode };
  const sendRef = useRef<(text: string, overrideMode?: AssistantMode) => void>(() => {});
  const startListeningRef = useRef<() => void>(() => {});

  const getVoicePlayer = useCallback(() => {
    if (!voicePlayerRef.current) {
      voicePlayerRef.current = new GeminiVoicePlayer();
    }
    return voicePlayerRef.current;
  }, []);

  const stopTypewriter = useCallback(() => {
    if (typeTimerRef.current) {
      window.clearInterval(typeTimerRef.current);
      typeTimerRef.current = 0;
    }
  }, []);

  /**
   * Smoothly types revealed text right alongside the live Gemini Eclipse narration
   * instead of dumping the whole reply silently before audio begins.
   */
  const pumpTypewriter = useCallback(() => {
    if (typeTimerRef.current) return;
    typeTimerRef.current = window.setInterval(() => {
      const botId = activeBotIdRef.current;
      const target = revealedTargetRef.current;
      const shown = revealedShownRef.current;
      if (!botId) {
        stopTypewriter();
        return;
      }
      if (shown.length >= target.length) {
        if (streamDoneRef.current) stopTypewriter();
        return;
      }
      // Reveal characters smoothly at the exact pace of the live Gemini voice clip
      const step = Math.max(1, charsPerTickRef.current);
      const nextText = target.slice(0, Math.min(target.length, shown.length + step));
      revealedShownRef.current = nextText;
      setMessages((prev) => prev.map((m) => (m.id === botId ? { ...m, text: nextText } : m)));
    }, 45);
  }, [stopTypewriter]);

  useEffect(() => {
    getVoicePlayer().setPace(voicePace);
    liveClientRef.current?.sendPace(voicePace);
    try {
      localStorage.setItem(PACE_STORAGE_KEY, String(voicePace));
    } catch {
      // ignore storage errors
    }
  }, [getVoicePlayer, voicePace]);

  const cyclePace = useCallback(() => {
    setVoicePace((prev) => {
      const idx = PACE_OPTIONS.indexOf(prev);
      return PACE_OPTIONS[(idx + 1) % PACE_OPTIONS.length];
    });
  }, []);

  const poke = useCallback(() => {
    setFaded(false);
    window.clearTimeout(fadeTimerRef.current);
    fadeTimerRef.current = window.setTimeout(() => {
      if (statusRef.current === 'idle' && !liveClientRef.current?.isActive()) {
        setFaded(true);
      }
    }, 30_000);
  }, []);

  useEffect(() => {
    poke();
    return () => window.clearTimeout(fadeTimerRef.current);
  }, [poke, status, open, input, messages.length, liveState]);

  useEffect(() => {
    if (openSignal > 0) {
      setDismissed(false);
      setOpen(true);
      poke();
    }
  }, [openSignal, poke]);

  // Keep dragged orb inside the viewport when rotating phone / resizing window
  useEffect(() => {
    const onResize = () => {
      setOrbPos((prev) => (prev ? clampOrbPos(prev) : null));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // ----- Gemini Eclipse voice output -----
  const finishIfDone = useCallback(() => {
    const stillSpeaking = voicePlayerRef.current?.isSpeaking() ?? false;
    if (!streamDoneRef.current || stillSpeaking) return;
    setStatus((s) => (s === 'speaking' || s === 'thinking' ? 'idle' : s));
    const st = settingsRef.current;
    if (st.handsFree && st.open && st.voiceReply) {
      window.setTimeout(() => startListeningRef.current(), 350);
    }
  }, []);

  useEffect(() => {
    const player = getVoicePlayer();
    player.setCallbacks({
      onSpeakingChange: (speaking) => {
        if (speaking) {
          setVoiceError(null);
          setStatus('speaking');
        } else {
          finishIfDone();
        }
      },
      onError: () => {
        setVoiceError('Voice temporarily busy — text reply is ready');
        const botId = activeBotIdRef.current;
        if (botId && revealedTargetRef.current) {
          pumpTypewriter();
        }
      },
    });
    return () => {
      player.dispose();
      voicePlayerRef.current = null;
    };
  }, [finishIfDone, getVoicePlayer, pumpTypewriter]);

  const cancelSpeech = useCallback(() => {
    voicePlayerRef.current?.cancel();
  }, []);

  const enqueueNarration = useCallback(
    (rawChunk: string, fullTextOnStart?: string) => {
      const clean = speakable(rawChunk);
      if (!clean) {
        if (fullTextOnStart) {
          revealedTargetRef.current = fullTextOnStart;
          pumpTypewriter();
        }
        return;
      }
      const player = getVoicePlayer();
      player.enqueue(clean, (durationSec) => {
        window.clearTimeout(audioFallbackTimerRef.current);
        const revealTarget = fullTextOnStart ?? rawChunk;
        revealedTargetRef.current += revealTarget;
        // Match typewriter tick size (~45ms interval = ~22 ticks/sec) to real spoken clip duration
        if (durationSec > 0.5) {
          const ticks = Math.max(10, (durationSec * 1000) / 45);
          charsPerTickRef.current = Math.max(1, Math.ceil(revealTarget.length / ticks));
        } else {
          charsPerTickRef.current = Math.max(1, Math.round(2 * settingsRef.current.voicePace));
        }
        pumpTypewriter();
      });
    },
    [getVoicePlayer, pumpTypewriter]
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

  // ----- send message -----
  const send = useCallback(
    async (rawText: string, overrideMode?: AssistantMode) => {
      const text = rawText.trim();
      if (!text) return;

      killRecognition();
      cancelSpeech();
      stopTypewriter();
      setVoiceError(null);
      getVoicePlayer().unlock();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const activeMode = overrideMode ?? settingsRef.current.mode;
      const userMsg: Msg = { id: uid(), role: 'user', text };
      const botId = uid();
      activeBotIdRef.current = botId;
      revealedTargetRef.current = '';
      revealedShownRef.current = '';

      const history: ChatTurn[] = [...messagesRef.current.filter((m) => !m.local), userMsg].map((m) => ({
        role: m.role,
        text: m.text,
      }));
      setOpen(true);
      setMenuOpen(false);
      setMessages((prev) => [...prev, userMsg, { id: botId, role: 'assistant', text: '', mode: activeMode }]);
      setInput('');
      setInterim('');
      setStatus('thinking');
      streamDoneRef.current = false;

      const st = settingsRef.current;
      const isSimpleGreeting =
        /^(hi|hii|hello|hey|namaste|ok|okay|thanks|thank you|bye|good morning|good night)[!.\s]*$/i.test(
          text
        );
      let pageCtx: PageContext | null = null;
      if (st.usePage && !isSimpleGreeting) {
        try {
          pageCtx = await Promise.race([
            getPageContext(),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
          ]);
        } catch {
          pageCtx = null;
        }
      }
      if (controller.signal.aborted) return;

      window.clearTimeout(audioFallbackTimerRef.current);
      let firstQueued = false;
      let queuedEnd = 0;

      // Safety fallback: if Gemini voice takes >5.5s to start, begin writing so UI never feels stuck
      if (settingsRef.current.voiceReply) {
        audioFallbackTimerRef.current = window.setTimeout(() => {
          if (controller.signal.aborted) return;
          if (!revealedTargetRef.current && latestFullRef.current) {
            charsPerTickRef.current = Math.max(1, Math.round(2 * settingsRef.current.voicePace));
            revealedTargetRef.current = latestFullRef.current;
            pumpTypewriter();
          }
        }, 5500);
      }

      const updateBotInstant = (full: string) => {
        revealedTargetRef.current = full;
        revealedShownRef.current = full;
        setMessages((prev) => prev.map((m) => (m.id === botId ? { ...m, text: full } : m)));
      };

      const latestFullRef = { current: '' };

      try {
        const full = await streamAssistantReply({
          messages: history,
          pageImage: pageCtx?.imageB64 ?? null,
          pageNumber: pageCtx?.pageNumber ?? null,
          fileName,
          mode: activeMode,
          signal: controller.signal,
          onText: (partial) => {
            latestFullRef.current = partial;
            if (!settingsRef.current.voiceReply) {
              updateBotInstant(partial);
              return;
            }
            // Start Gemini voice clip #1 the moment the first short sentence arrives
            // so voice & writing begin together right away
            if (!firstQueued) {
              const first = takeFirstSentence(partial);
              if (first.chunk) {
                firstQueued = true;
                queuedEnd = first.next;
                enqueueNarration(first.chunk, first.chunk);
              }
            }
          },
        });
        if (controller.signal.aborted) return;
        latestFullRef.current = full;
        if (settingsRef.current.voiceReply) {
          if (!firstQueued) {
            // Very short reply: one single call synced right with writing
            const spoken = clipForSpeech(full, 240);
            enqueueNarration(spoken, full);
          } else {
            const rest = full.slice(queuedEnd);
            if (rest.trim()) {
              const spokenRest = clipForSpeech(rest, 220);
              enqueueNarration(spokenRest, rest);
            }
          }
        } else {
          updateBotInstant(full);
        }
        streamDoneRef.current = true;
        finishIfDone();
      } catch (err) {
        if (controller.signal.aborted) return;
        window.clearTimeout(audioFallbackTimerRef.current);
        streamDoneRef.current = true;
        stopTypewriter();
        const offline = typeof navigator !== 'undefined' && !navigator.onLine;
        const message = offline
          ? 'Internet nahi hai. Online aake dobara try karo.'
          : err instanceof Error && err.message
            ? err.message
            : 'Kuch gadbad ho gayi. Dobara try karo.';
        setMessages((prev) =>
          prev.map((m) => (m.id === botId ? { ...m, text: message, local: true } : m))
        );
        setStatus('idle');
      }
    },
    [
      cancelSpeech,
      enqueueNarration,
      fileName,
      finishIfDone,
      getPageContext,
      getVoicePlayer,
      killRecognition,
      stopTypewriter,
    ]
  );
  sendRef.current = send;

  // ----- voice listening -----
  const stopListening = useCallback(() => {
    try {
      recRef.current?.stop?.();
    } catch {
      // ignore
    }
  }, []);

  const startListening = useCallback(() => {
    setVoiceError(null);
    if (!SpeechRecognitionCtor) {
      setOpen(true);
      setVoiceError('Is browser me mic support nahi hai — Chrome use karo ya likh ke pucho.');
      return;
    }
    if (recRef.current) {
      try {
        recRef.current.stop?.();
      } catch {
        // ignore
      }
      recRef.current = null;
      return;
    }
    getVoicePlayer().unlock();
    setOpen(true);
    cancelSpeech();
    abortRef.current?.abort();
    window.clearTimeout(audioFallbackTimerRef.current);

    const rec = new SpeechRecognitionCtor();
    rec.lang = settingsRef.current.lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';

    rec.onstart = () => {
      setVoiceError(null);
      setStatus('listening');
    };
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
      const code = String(e?.error || '');
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        setHandsFree(false);
        setVoiceError('Mic permission allow karo (browser lock icon → Microphone → Allow).');
        recRef.current = null;
        setStatus('idle');
      } else if (code === 'audio-capture') {
        setVoiceError('Mic detect nahi hua. Check karo koi aur app mic use na kar rahi ho.');
        recRef.current = null;
        setStatus('idle');
      } else if (code === 'network') {
        setVoiceError('Voice recognition ke liye internet chahiye. Likh ke bhi puch sakte ho.');
        recRef.current = null;
        setStatus('idle');
      } else if (code === 'language-not-supported') {
        setLang('en-IN');
        setVoiceError('Switched mic language to EN — tap mic again.');
        recRef.current = null;
        setStatus('idle');
      } else if (code === 'no-speech') {
        setVoiceError('Kuch sunayi nahi diya — mic tap karke thoda close bolo.');
      }
    };
    rec.onend = () => {
      recRef.current = null;
      setInterim('');
      const heard = finalText.trim();
      if (heard) {
        emptyListensRef.current = 0;
        setVoiceError(null);
        sendRef.current(heard);
      } else {
        setStatus('idle');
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
      setStatus('listening');
    } catch {
      recRef.current = null;
      setStatus('idle');
      setVoiceError('Mic start nahi ho paya — ek baar aur tap karo ya permission allow karo.');
    }
  }, [cancelSpeech, getVoicePlayer]);
  startListeningRef.current = startListening;

  const stopLive = useCallback(() => {
    liveClientRef.current?.stop();
    liveUserBufRef.current = '';
    liveAiBufRef.current = '';
    setLiveUserText('');
    setLiveAiText('');
    setLiveMuted(false);
    setLiveLevel(0);
    setLiveState('off');
    setStatus('idle');
  }, []);

  const startLive = useCallback(() => {
    killRecognition();
    cancelSpeech();
    stopTypewriter();
    abortRef.current?.abort();
    window.clearTimeout(audioFallbackTimerRef.current);
    setVoiceError(null);
    setMenuOpen(false);
    setOpen(true);

    if (!liveClientRef.current) {
      liveClientRef.current = new GeminiLiveClient();
    }
    const client = liveClientRef.current;
    client.setCallbacks({
      onStateChange: (state) => {
        if (state === 'connecting') {
          setLiveState('connecting');
          setStatus('thinking');
        } else if (state === 'live') {
          setLiveState('live');
          setStatus('listening');
        } else {
          setLiveState('off');
          setLiveMuted(false);
          setLiveLevel(0);
          setStatus('idle');
        }
      },
      onSpeakingChange: (speaking) => {
        if (!client.isActive()) return;
        setStatus(speaking ? 'speaking' : 'listening');
      },
      onUserText: (chunk) => {
        liveUserBufRef.current = (liveUserBufRef.current + chunk).trimStart();
        setLiveUserText(liveUserBufRef.current);
      },
      onAiText: (chunk) => {
        liveAiBufRef.current = liveAiBufRef.current + chunk;
        setLiveAiText(liveAiBufRef.current.trimStart());
      },
      onInterrupted: () => {
        liveAiBufRef.current = '';
        setLiveAiText('');
        setStatus('listening');
      },
      onTurnComplete: () => {
        const uText = liveUserBufRef.current.trim();
        const aText = liveAiBufRef.current.trim();
        if (uText || aText) {
          setMessages((prev) => [
            ...prev,
            ...(uText ? [{ id: uid(), role: 'user' as const, text: uText }] : []),
            ...(aText ? [{ id: uid(), role: 'assistant' as const, text: aText, mode: settingsRef.current.mode }] : []),
          ]);
        }
        liveUserBufRef.current = '';
        liveAiBufRef.current = '';
        setLiveUserText('');
        setLiveAiText('');
      },
      onError: (msg) => {
        setVoiceError(msg);
      },
      onLevelChange: (lvl) => {
        setLiveLevel(lvl);
      },
    });

    const st = settingsRef.current;
    void client.start({
      fileName,
      mode: st.mode,
      pace: st.voicePace,
    });

    // Attach current PDF page snapshot right away without blocking mic open
    if (st.usePage) {
      getPageContext()
        .then((ctx) => {
          if (ctx?.imageB64 && client.isActive()) {
            client.sendPageImage(ctx.imageB64);
          }
        })
        .catch(() => {});
    }
  }, [cancelSpeech, fileName, getPageContext, killRecognition, stopTypewriter]);

  const stopEverything = useCallback(() => {
    window.clearTimeout(audioFallbackTimerRef.current);
    abortRef.current?.abort();
    cancelSpeech();
    stopTypewriter();
    if (liveClientRef.current?.isActive()) {
      stopLive();
    }
    if (activeBotIdRef.current && revealedTargetRef.current) {
      const botId = activeBotIdRef.current;
      const target = revealedTargetRef.current;
      revealedShownRef.current = target;
      setMessages((prev) => prev.map((m) => (m.id === botId ? { ...m, text: target } : m)));
    }
    streamDoneRef.current = true;
    killRecognition();
    setInterim('');
    setStatus('idle');
  }, [cancelSpeech, killRecognition, stopLive, stopTypewriter]);

  const closePanel = useCallback(() => {
    stopEverything();
    setHandsFree(false);
    setMenuOpen(false);
    setExpanded(false);
    setOpen(false);
  }, [stopEverything]);

  const copyMessage = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } catch {
      // clipboard unavailable
    }
  }, []);

  useEffect(() => {
    if (open && messagesRef.current.length === 0) {
      setMessages([{ id: uid(), role: 'assistant', text: GREETING, local: true }]);
    }
  }, [open]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, interim, open, expanded]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      stopTypewriter();
      voicePlayerRef.current?.dispose();
      liveClientRef.current?.stop();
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
    [stopTypewriter]
  );

  // Keyboard shortcuts: A = open/close, M = mic, Esc = stop/close
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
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
        if (settingsRef.current.open) closePanel();
        else {
          setDismissed(false);
          setOpen(true);
        }
        poke();
      } else if (k === 'm') {
        e.preventDefault();
        if (recRef.current) stopListening();
        else startListening();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closePanel, poke, startListening, stopEverything, stopListening]);

  const busy = status !== 'idle';
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const orbBottom = hasDock && !inGutter ? 'bottom-[84px]' : 'bottom-4';
  const cardBottom = hasDock ? 'bottom-[148px]' : 'bottom-[76px]';
  const cardRightClass = inGutter ? 'sm:right-[78px]' : 'sm:right-4';

  return (
    <>
      {open && (
        <div
          onPointerDown={poke}
          onPointerEnter={poke}
          onFocusCapture={poke}
          className={`fixed ${cardBottom} left-3 right-3 sm:left-auto ${cardRightClass} sm:w-[410px] z-[45] flex flex-col rounded-[28px] bg-[#0E1320]/96 backdrop-blur-2xl border-2 border-[#3B5998]/55 text-zinc-100 shadow-[0_24px_70px_rgba(0,0,0,0.75)] overflow-hidden transition-all duration-700 hover:opacity-100 focus-within:opacity-100 ${
            faded ? 'opacity-0 pointer-events-none' : 'opacity-100'
          } ${expanded ? 'max-h-[68dvh] h-[520px]' : 'max-h-[46dvh]'}`}
        >
          {/* Minimal Clean Gemini Dark Top Bar */}
          <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2 border-b border-white/[0.08]">
            {/* Fast / Strong / Live segmented toggle */}
            <div className="inline-flex items-center p-0.5 rounded-full bg-white/[0.06] border border-white/10">
              <button
                type="button"
                onClick={() => setMode('fast')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors ${
                  mode === 'fast' && liveState === 'off'
                    ? 'bg-[#1D2B4B] text-[#93C5FD] shadow-sm'
                    : 'text-zinc-400 hover:text-[#93C5FD]'
                }`}
              >
                <Zap className="w-3 h-3" strokeWidth={2.5} />
                Fast
              </button>
              <button
                type="button"
                onClick={() => setMode('strong')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors ${
                  mode === 'strong' && liveState === 'off'
                    ? 'bg-[#291F4A] text-[#C4B5FD] shadow-sm'
                    : 'text-zinc-400 hover:text-[#C4B5FD]'
                }`}
              >
                <Brain className="w-3 h-3" strokeWidth={2.5} />
                Strong
              </button>
              <button
                type="button"
                onClick={() => {
                  if (liveState !== 'off') stopLive();
                  else startLive();
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors ${
                  liveState !== 'off'
                    ? 'bg-emerald-500 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-emerald-300'
                }`}
              >
                <Radio className={`w-3 h-3 ${liveState === 'live' ? 'animate-pulse' : ''}`} strokeWidth={2.5} />
                Live
              </button>
            </div>

            <div className="relative flex items-center gap-1">
              <button
                type="button"
                onClick={() => setUsePage((v) => !v)}
                title={usePage ? 'Reading current PDF page' : 'Page vision off'}
                aria-label="Toggle page context"
                className={`p-1.5 rounded-full transition-colors ${
                  usePage ? 'text-[#93C5FD] bg-[#1D2B4B]' : 'text-zinc-500 hover:text-zinc-200'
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
                title={voiceReply ? 'Gemini Eclipse voice on' : 'Voice reply off'}
                aria-label="Toggle voice reply"
                className={`p-1.5 rounded-full transition-colors ${
                  voiceReply ? 'text-[#93C5FD] bg-[#1D2B4B]' : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                {voiceReply ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={cyclePace}
                title="Change AI voice speed (0.75× – 2×)"
                aria-label="Change voice speed"
                className="px-2 py-1 rounded-full text-[11px] font-bold tabular-nums text-[#93C5FD] bg-[#1D2B4B] border border-[#5B8DEF]/40 hover:bg-[#25375F] transition-colors"
              >
                {voicePace}×
              </button>

              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                title={expanded ? 'Compact overlay' : 'Expand full chat'}
                aria-label={expanded ? 'Collapse chat' : 'Expand chat'}
                className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors"
              >
                {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="More options"
                className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors"
              >
                <MoreVertical className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={closePanel}
                aria-label="Close AI"
                title="Close"
                className="w-7 h-7 rounded-full flex items-center justify-center bg-white/[0.08] border border-white/15 text-zinc-200 hover:bg-rose-500 hover:border-rose-400 hover:text-white transition-colors"
              >
                <X className="w-4 h-4" strokeWidth={2.5} />
              </button>

              {/* Clean Dark Overflow Menu */}
              {menuOpen && (
                <div className="absolute right-0 top-9 z-20 w-52 rounded-2xl bg-[#151C2C] border border-white/15 shadow-2xl p-1.5 space-y-1">
                  <div className="px-2.5 pt-1.5 pb-1">
                    <div className="flex items-center justify-between text-[11px] text-zinc-400 mb-1.5">
                      <span>AI voice speed</span>
                      <span className="font-bold text-[#93C5FD] tabular-nums">{voicePace}×</span>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {PACE_OPTIONS.map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setVoicePace(p)}
                          className={`py-1 rounded-lg text-[10.5px] font-semibold tabular-nums transition-colors ${
                            voicePace === p
                              ? 'bg-[#1D2B4B] text-[#93C5FD] border border-[#5B8DEF]/50'
                              : 'bg-white/[0.05] text-zinc-400 hover:text-white hover:bg-white/[0.1]'
                          }`}
                        >
                          {p}×
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="h-px bg-white/10 mx-1.5" />
                  <button
                    type="button"
                    onClick={() => {
                      const next = !handsFree;
                      setHandsFree(next);
                      setMenuOpen(false);
                      if (next) {
                        setVoiceReply(true);
                        if (!busy) startListening();
                      } else {
                        stopEverything();
                      }
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.06]"
                  >
                    <Headphones className={`w-3.5 h-3.5 ${handsFree ? 'text-emerald-400' : 'text-zinc-400'}`} />
                    {handsFree ? 'Hands-free: On' : 'Hands-free: Off'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLang((l) => (l === 'en-IN' ? 'hi-IN' : 'en-IN'));
                      setMenuOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.06]"
                  >
                    <span>Mic language</span>
                    <span className="font-bold text-[#93C5FD]">{lang === 'en-IN' ? 'EN' : 'HI'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      stopEverything();
                      setMessages([{ id: uid(), role: 'assistant', text: GREETING, local: true }]);
                      setMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs text-rose-400 hover:bg-rose-500/15"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear chat
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Caption View OR Full Chat View */}
          {!expanded ? (
            <div ref={scrollRef} className="px-5 py-2.5 overflow-y-auto overscroll-contain max-h-[28dvh]">
              {liveState !== 'off' ? (
                <div className="space-y-2.5 py-1">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-medium">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          liveState === 'connecting'
                            ? 'bg-amber-400 animate-pulse'
                            : status === 'speaking'
                              ? 'bg-sky-400 animate-ping'
                              : liveMuted
                                ? 'bg-zinc-500'
                                : 'bg-emerald-400 animate-pulse'
                        }`}
                      />
                      <span className="text-zinc-200 font-semibold">
                        {liveState === 'connecting'
                          ? 'Connecting Gemini Live…'
                          : liveMuted
                            ? 'Mic muted'
                            : status === 'speaking'
                              ? 'Disha speaking · interrupt anytime'
                              : 'Live · just talk naturally'}
                      </span>
                    </div>
                    {!liveMuted && liveState === 'live' && (
                      <div className="flex items-end gap-0.5 h-3.5">
                        {[0.35, 0.7, 1, 0.6].map((mul, idx) => (
                          <span
                            key={idx}
                            className="w-1 rounded-full bg-emerald-400 transition-all duration-75"
                            style={{
                              height: `${Math.max(4, Math.min(14, Math.round(4 + liveLevel * 14 * mul)))}px`,
                            }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                  {liveUserText && (
                    <p className="text-[13.5px] text-emerald-300 italic">{liveUserText}</p>
                  )}
                  {liveAiText ? (
                    <div className="text-[15.5px] leading-[1.6] text-zinc-100">
                      {renderFormattedReply(liveAiText, status === 'speaking')}
                    </div>
                  ) : !liveUserText && lastAssistant?.text && !lastAssistant.local ? (
                    <div className="text-[14.5px] leading-[1.55] text-zinc-300">
                      {renderFormattedReply(lastAssistant.text, false)}
                    </div>
                  ) : null}
                </div>
              ) : interim ? (
                <p className="text-[16px] leading-relaxed text-emerald-300 italic">{interim}</p>
              ) : status === 'listening' ? (
                <div className="flex items-center gap-2.5 py-2 text-[15px] text-emerald-300 font-medium">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping" />
                  <span>Listening… bolo apna question</span>
                </div>
              ) : lastAssistant ? (
                <div className="space-y-2">
                  {lastAssistant.text ? (
                    <div className="text-[15.5px] leading-[1.6] text-zinc-100">
                      {renderFormattedReply(
                        lastAssistant.text,
                        status === 'thinking' && !streamDoneRef.current
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 py-2 text-sm text-zinc-400">
                      <span className="flex gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#60A5FA] animate-bounce" />
                        <span className="w-1.5 h-1.5 rounded-full bg-[#818CF8] animate-bounce [animation-delay:120ms]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-[#C084FC] animate-bounce [animation-delay:240ms]" />
                      </span>
                      <span>{mode === 'strong' ? 'Solving carefully…' : 'Thinking…'}</span>
                    </div>
                  )}
                  {!lastAssistant.local && lastAssistant.text && !busy && (
                    <div className="flex items-center gap-3 pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          getVoicePlayer().unlock();
                          setVoiceError(null);
                          const spoken = clipForSpeech(lastAssistant.text, 240);
                          cancelSpeech();
                          const player = getVoicePlayer();
                          const clean = speakable(spoken);
                          if (clean) player.enqueue(clean);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#93C5FD] hover:text-white transition-colors"
                      >
                        <Volume2 className="w-3 h-3" />
                        Listen
                      </button>
                      <button
                        type="button"
                        onClick={() => copyMessage(lastAssistant.id, lastAssistant.text)}
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-100 transition-colors"
                      >
                        {copiedId === lastAssistant.id ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[15.5px] leading-relaxed text-zinc-300">{GREETING}</p>
              )}
            </div>
          ) : (
            <div
              ref={scrollRef}
              className="flex-1 overflow-y-auto px-4 py-2 space-y-3 overscroll-contain"
            >
              {messages.map((m, i) => {
                const isStreamingLast =
                  i === messages.length - 1 && m.role === 'assistant' && !streamDoneRef.current;
                return (
                  <div
                    key={m.id}
                    className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-[14px] leading-relaxed break-words ${
                        m.role === 'user'
                          ? 'bg-[#1D2B4B] border border-[#5B8DEF]/45 text-[#E8F0FE] font-medium rounded-br-sm'
                          : 'bg-white/[0.06] border border-white/10 text-zinc-100 rounded-bl-sm'
                      }`}
                    >
                      {m.role === 'user' ? (
                        m.text
                      ) : m.text ? (
                        renderFormattedReply(m.text, isStreamingLast)
                      ) : (
                        <div className="flex items-center gap-2 py-0.5 text-xs text-zinc-400">
                          <span className="flex gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#60A5FA] animate-bounce" />
                            <span className="w-1.5 h-1.5 rounded-full bg-[#818CF8] animate-bounce [animation-delay:120ms]" />
                            <span className="w-1.5 h-1.5 rounded-full bg-[#C084FC] animate-bounce [animation-delay:240ms]" />
                          </span>
                          <span>{m.mode === 'strong' ? 'Solving step-by-step…' : 'Replying…'}</span>
                        </div>
                      )}
                    </div>
                    {m.role === 'assistant' && !m.local && m.text && !isStreamingLast && (
                      <button
                        type="button"
                        onClick={() => copyMessage(m.id, m.text)}
                        className="mt-1 ml-1 inline-flex items-center gap-1 text-[10.5px] text-zinc-400 hover:text-zinc-100"
                      >
                        {copiedId === m.id ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            Copy
                          </>
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
              {interim && (
                <div className="flex justify-end">
                  <div className="max-w-[88%] rounded-2xl rounded-br-sm px-3.5 py-2 text-sm bg-[#1D2B4B] text-[#BFDBFE] italic">
                    {interim}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Crisp Quick Action Row */}
          {voiceError && (
            <p className="px-4 pb-1 text-[11px] text-amber-300 font-medium">{voiceError}</p>
          )}
          <div className="flex gap-1.5 overflow-x-auto px-4 py-1.5 [scrollbar-width:none]">
            {QUICK_ACTIONS.map((q) => (
              <button
                key={q.label}
                type="button"
                disabled={busy}
                onClick={() => send(q.prompt, q.preferredMode ?? mode)}
                className="shrink-0 px-3 py-1 rounded-full text-[11.5px] font-semibold bg-white/[0.06] border border-white/15 text-[#BFDBFE] hover:bg-[#1D2B4B] hover:border-[#5B8DEF]/50 disabled:opacity-35 transition-colors whitespace-nowrap"
              >
                {q.label}
              </button>
            ))}
          </div>

          {/* Clean Dark Input Row */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const txt = input.trim();
              if (!txt) return;
              if (liveState === 'live' && liveClientRef.current?.isActive()) {
                liveClientRef.current.sendText(txt);
                setMessages((prev) => [...prev, { id: uid(), role: 'user', text: txt }]);
                setInput('');
              } else {
                send(txt);
              }
            }}
            className="flex items-center gap-2 px-3 pb-3 pt-1"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                liveState === 'live'
                  ? 'Talk aloud or type here…'
                  : mode === 'strong'
                    ? 'Ask a JEE problem…'
                    : 'Ask anything…'
              }
              className="flex-1 min-w-0 rounded-full border-2 border-white/15 bg-[#151C2C] px-4 py-2 text-[13.5px] text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#5B8DEF] focus:bg-[#192238]"
            />
            {liveState !== 'off' ? (
              input.trim() ? (
                <button
                  type="submit"
                  aria-label="Send"
                  className="w-9 h-9 rounded-full bg-[#3B82F6] text-white flex items-center justify-center shrink-0 hover:bg-[#2563EB] transition-colors shadow-sm"
                >
                  <Send className="w-4 h-4" />
                </button>
              ) : (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setLiveMuted((m) => {
                        liveClientRef.current?.setMuted(!m);
                        return !m;
                      });
                    }}
                    aria-label={liveMuted ? 'Unmute mic' : 'Mute mic'}
                    className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
                      liveMuted
                        ? 'bg-zinc-800 border border-white/15 text-zinc-400'
                        : 'bg-emerald-500/20 border border-emerald-400/40 text-emerald-300'
                    }`}
                  >
                    {liveMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={stopLive}
                    aria-label="End live call"
                    className="w-9 h-9 rounded-full bg-rose-500 text-white flex items-center justify-center hover:bg-rose-400 transition-colors"
                  >
                    <PhoneOff className="w-4 h-4" />
                  </button>
                </div>
              )
            ) : status === 'listening' ? (
              <button
                type="button"
                onClick={stopListening}
                aria-label="Stop listening"
                className="w-9 h-9 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 animate-pulse shadow-[0_0_16px_rgba(16,185,129,0.5)]"
              >
                <Mic className="w-4 h-4" />
              </button>
            ) : busy ? (
              <button
                type="button"
                onClick={stopEverything}
                aria-label="Stop"
                className="w-9 h-9 rounded-full bg-rose-500 text-white flex items-center justify-center shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : input.trim() ? (
              <button
                type="submit"
                aria-label="Send"
                className="w-9 h-9 rounded-full bg-[#3B82F6] text-white flex items-center justify-center shrink-0 hover:bg-[#2563EB] transition-colors shadow-sm"
              >
                <Send className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={startLive}
                aria-label="Start Gemini Live voice"
                title="Start real-time voice conversation"
                className="w-9 h-9 rounded-full bg-emerald-500/20 border border-emerald-400/35 text-emerald-300 flex items-center justify-center shrink-0 hover:bg-emerald-500/30 transition-colors"
              >
                <Mic className="w-4 h-4" />
              </button>
            )}
          </form>
        </div>
      )}

      {/* Independent, movable Gemini Dark-Theme Floating Orb — fades transparent after 30s idle */}
      {dismissed && !open ? (
        <button
          type="button"
          onClick={() => {
            setDismissed(false);
            poke();
          }}
          aria-label="Show Gemini AI"
          title="Show Gemini"
          className={`fixed right-0 ${orbBottom} z-[46] h-12 w-6 rounded-l-full bg-[#0E1320]/95 border-y-2 border-l-2 border-[#5B8DEF]/80 flex items-center justify-center shadow-lg transition-opacity duration-700 hover:opacity-100 focus-visible:opacity-100 ${
            faded ? 'opacity-0' : 'opacity-90'
          }`}
        >
          <span className="w-1.5 h-5 rounded-full bg-gradient-to-b from-[#60A5FA] via-[#818CF8] to-[#C084FC]" />
        </button>
      ) : (
        <div
          onPointerDown={poke}
          onPointerEnter={poke}
          style={
            orbPos
              ? { left: `${orbPos.x}px`, top: `${orbPos.y}px` }
              : undefined
          }
          className={`fixed ${
            orbPos ? '' : `${inGutter ? 'right-2' : 'right-3'} ${orbBottom}`
          } z-[46] group`}
        >
          <div className="relative">
            <EclipseOrb
              status={status}
              open={open}
              faded={faded}
              dragging={isDraggingOrb}
              onPointerEnter={poke}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                const rect = e.currentTarget.getBoundingClientRect();
                dragRef.current = {
                  pointerId: e.pointerId,
                  startX: e.clientX,
                  startY: e.clientY,
                  originX: rect.left,
                  originY: rect.top,
                  moved: false,
                };
                poke();
              }}
              onPointerMove={(e) => {
                const d = dragRef.current;
                if (!d || d.pointerId !== e.pointerId) return;
                const dx = e.clientX - d.startX;
                const dy = e.clientY - d.startY;
                if (!d.moved && Math.hypot(dx, dy) > 6) {
                  d.moved = true;
                  setIsDraggingOrb(true);
                }
                if (d.moved) {
                  const next = clampOrbPos({ x: d.originX + dx, y: d.originY + dy });
                  setOrbPos(next);
                }
              }}
              onPointerUp={(e) => {
                const d = dragRef.current;
                if (!d || d.pointerId !== e.pointerId) return;
                dragRef.current = null;
                setIsDraggingOrb(false);
                if (d.moved) {
                  setOrbPos((curr) => {
                    if (curr) {
                      try {
                        localStorage.setItem(ORB_POS_KEY, JSON.stringify(curr));
                      } catch {
                        // ignore storage errors
                      }
                    }
                    return curr;
                  });
                  poke();
                  return;
                }
                // Regular tap: toggle/start Gemini Live voice conversation
                getVoicePlayer().unlock();
                if (liveState !== 'off') {
                  stopLive();
                } else if (status === 'listening') {
                  stopListening();
                } else if (status === 'speaking' || status === 'thinking') {
                  stopEverything();
                } else {
                  startLive();
                }
                poke();
              }}
            />
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (open || liveState !== 'off' || status !== 'idle') {
                  closePanel();
                } else {
                  setDismissed(true);
                }
              }}
              aria-label={open ? 'Close AI' : 'Hide AI'}
              title={open ? 'Close AI' : 'Hide AI'}
              className={`absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#151C2C] border border-[#5B8DEF]/70 text-zinc-200 hover:bg-rose-500 hover:border-rose-400 hover:text-white flex items-center justify-center shadow-md transition-opacity duration-700 active:scale-90 group-hover:opacity-100 hover:opacity-100 focus-visible:opacity-100 ${
                faded && !isDraggingOrb ? 'opacity-0' : 'opacity-100'
              }`}
            >
              <X className="w-3 h-3" strokeWidth={2.75} />
            </button>
          </div>
        </div>
      )}
    </>
  );
};
