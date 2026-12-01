let voicesCache: SpeechSynthesisVoice[] = [];
let neuralAudio: HTMLAudioElement | null = null;
let neuralUrl: string | null = null;
let neuralSeq = 0;

export interface SpeakOptions {
  voiceName?: string;
  rate?: number;
  onStart?: () => void;
  onEnd?: () => void;
}

export function initVoices(): void {
  const load = () => {
    voicesCache = window.speechSynthesis.getVoices();
  };
  load();
  window.speechSynthesis.addEventListener('voiceschanged', load);
}

export function getVoices(): SpeechSynthesisVoice[] {
  if (!voicesCache.length) voicesCache = window.speechSynthesis.getVoices();
  return voicesCache;
}

export function speak(
  text: string,
  opts: SpeakOptions = {},
): void {
  const clean = stripForSpeech(text);
  if (!clean) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const utter = new SpeechSynthesisUtterance(clean);
  const voices = getVoices();
  const voice =
    (opts.voiceName && voices.find((v) => v.name === opts.voiceName)) ||
    voices.find((v) => /guy|ryan|david|george|aria|jenny|zira/i.test(v.name) && /en/i.test(v.lang)) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('en')) ||
    voices[0];
  if (voice) utter.voice = voice;
  utter.rate = opts.rate ?? 1.02;
  utter.pitch = 1;
  utter.volume = 1;
  utter.onstart = () => opts.onStart?.();
  utter.onend = () => opts.onEnd?.();
  utter.onerror = () => opts.onEnd?.();
  synth.speak(utter);
}

/**
 * Speak through a neural engine synthesised in the main process: JARVIS's own
 * cloned voice (Pocket TTS, offline) or Microsoft Edge's voices. Returns false
 * when synthesis is unavailable so callers can fall back to the Windows voice
 * instead of going silent.
 */
export async function speakNeural(text: string, opts: SpeakOptions = {}): Promise<boolean> {
  const clean = stripForSpeech(text);
  if (!clean) return true;
  cancelSpeech();
  if (!window.jarvis?.tts?.synth) {
    speak(text, opts);
    return false;
  }
  const seq = neuralSeq;

  let result: { ok: boolean; audio?: Uint8Array; mime?: string; provider?: string; error?: string };
  try {
    result = await window.jarvis.tts.synth(clean, opts.voiceName ?? '', opts.rate ?? 1.02);
  } catch (err) {
    result = { ok: false, error: (err as Error).message };
  }
  if (seq !== neuralSeq) return true;

  if (!result.ok || !result.audio || !result.audio.byteLength) {
    speak(text, opts);
    return false;
  }

  const type = result.mime || 'audio/mpeg';
  const blob = new Blob([result.audio as unknown as BlobPart], { type });
  neuralUrl = URL.createObjectURL(blob);
  const audio = new Audio(neuralUrl);
  // Pocket TTS renders at its natural pace; nudge playback to match the chosen rate.
  if (result.provider === 'pocket') {
    audio.playbackRate = Math.max(0.6, Math.min(1.6, opts.rate ?? 1.02));
  }
  neuralAudio = audio;
  let settled = false;
  let fellBack = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    if (neuralAudio === audio) {
      neuralAudio = null;
      if (neuralUrl) URL.revokeObjectURL(neuralUrl);
      neuralUrl = null;
    }
    opts.onEnd?.();
  };
  const fallback = () => {
    if (fellBack) return;
    fellBack = true;
    speak(text, opts);
  };
  audio.onended = finish;
  audio.onerror = () => {
    finish();
    fallback();
  };
  try {
    await audio.play();
    opts.onStart?.();
  } catch {
    finish();
    fallback();
    return false;
  }
  return true;
}

export function cancelSpeech(): void {
  neuralSeq++;
  window.speechSynthesis.cancel();
  if (neuralAudio) {
    neuralAudio.pause();
    neuralAudio.src = '';
    neuralAudio = null;
  }
  if (neuralUrl) {
    URL.revokeObjectURL(neuralUrl);
    neuralUrl = null;
  }
  // Stop a synthesis already running in the main process.
  void window.jarvis?.tts?.cancel?.();
}

export function stripForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_#>~]/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}
