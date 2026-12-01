import type { EdgeVoiceInfo } from '../../shared/types';
import { MsEdgeTTS, OUTPUT_FORMAT, type Voice } from 'msedge-tts';
import { log } from '../logger';
import { edgeSynthUrl } from './edgeToken';

export const DEFAULT_EDGE_VOICE = 'en-GB-RyanNeural';

const JARVIS_VOICES: Record<string, string> = {
  'en-GB-RyanNeural': 'British male — closest to JARVIS',
  'en-GB-ThomasNeural': 'British male — calm and formal',
  'en-GB-SoniaNeural': 'British female',
  'en-GB-LibbyNeural': 'British female',
  'en-US-GuyNeural': 'American male — deep',
  'en-US-ChristopherNeural': 'American male — authoritative',
};

let voicesCache: { at: number; voices: EdgeVoiceInfo[] } | null = null;
let active: MsEdgeTTS | null = null;
let patched = false;
let synthGeneration = 0;

function patchClient(): void {
  if (patched) return;
  patched = true;
  const client = MsEdgeTTS as unknown as {
    WSS_URL: string;
    getSynthUrl: () => Promise<string>;
  };
  client.WSS_URL = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
  // The bundled client still builds a v1 URL, which Microsoft now rejects.
  client.getSynthUrl = async () => edgeSynthUrl();
}

function prettyName(voice: Voice): string {
  return voice.FriendlyName
    .replace(/^Microsoft\s+/i, '')
    .replace(/\s*Online\s*\(Natural\)/i, '')
    .replace(/\s*-\s*English \([^)]*\)/i, '')
    .trim();
}

function sortVoices(a: EdgeVoiceInfo, b: EdgeVoiceInfo): number {
  const score = (v: EdgeVoiceInfo): number => {
    if (JARVIS_VOICES[v.id]?.includes('JARVIS')) return 0;
    if (v.locale === 'en-GB' && v.gender === 'Male') return 1;
    if (v.locale === 'en-US' && v.gender === 'Male') return 2;
    return 3;
  };
  const diff = score(a) - score(b);
  if (diff) return diff;
  return a.locale.localeCompare(b.locale) || a.name.localeCompare(b.name);
}

export async function listEdgeVoices(force = false): Promise<EdgeVoiceInfo[]> {
  if (!force && voicesCache && Date.now() - voicesCache.at < 60 * 60 * 1000) return voicesCache.voices;
  if (force) voicesCache = null;
  patchClient();
  const client = new MsEdgeTTS({ connectionTimeoutMs: 10000 });
  try {
    const raw = await client.getVoices();
    const voices = raw
      .filter((v) => /^en[-_]/i.test(v.Locale) && /Neural$/i.test(v.ShortName))
      .map<EdgeVoiceInfo>((v) => ({
        id: v.ShortName,
        name: prettyName(v),
        gender: v.Gender,
        locale: v.Locale,
        note: JARVIS_VOICES[v.ShortName],
      }))
      .sort(sortVoices);
    voicesCache = { at: Date.now(), voices };
    return voices;
  } finally {
    client.close();
  }
}

export async function synthesizeEdge(
  text: string,
  voiceName: string,
  rate = 1,
): Promise<Buffer> {
  patchClient();
  const voice = voiceName || DEFAULT_EDGE_VOICE;
  const locale = voice.match(/^([a-z]{2}-[A-Z]{2})-/)?.[1] ?? 'en-GB';
  const generation = ++synthGeneration;

  const attempt = async (): Promise<Buffer> => {
    if (generation !== synthGeneration) throw new Error('Speech cancelled');

    if (active) {
      try {
        active.close();
      } catch {
        /* already closed */
      }
      active = null;
    }

    const client = new MsEdgeTTS({ connectionTimeoutMs: 10000, synthesisTimeoutMs: 45000 });
    active = client;

    try {
      await client.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3, {
        voiceLocale: locale,
        sentenceBoundaryEnabled: false,
        wordBoundaryEnabled: false,
      });
      const { audioStream } = client.toStream(text, {
        rate: Math.max(0.6, Math.min(1.6, Number(rate) || 1)),
        pitch: '+0Hz',
        volume: '+0%',
      });
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        audioStream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        audioStream.on('end', resolve);
        audioStream.on('error', reject);
      });
      const audio = Buffer.concat(chunks);
      if (!audio.length) throw new Error('Edge TTS returned no audio');
      return audio;
    } finally {
      try {
        client.close();
      } catch {
        /* already closed */
      }
      if (active === client) active = null;
    }
  };

  try {
    return await attempt();
  } catch (err) {
    const message = (err as Error).message || '';
    const transient = /closed before|ECONNRESET|socket hang up|timed out|ETIMEDOUT/i.test(message);
    if (!transient || generation !== synthGeneration) throw err;
    log('edge speech retry', message);
    await new Promise((resolve) => setTimeout(resolve, 900));
    if (generation !== synthGeneration) throw new Error('Speech cancelled');
    return attempt();
  }
}

export function cancelEdgeSynthesis(): void {
  synthGeneration++;
  if (!active) return;
  try {
    active.close();
  } catch {
    /* already closed */
  }
  active = null;
}
