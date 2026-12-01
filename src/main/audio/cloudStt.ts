import type { TranscribeResult } from '../../shared/types';
import { log } from '../logger';
import { encodeWav } from './wav';

const CLOUD_STT_MODEL = 'whisper-large-v3-turbo';
const TRANSCRIBE_PROMPT =
  'Jarvis voice commands about Windows apps, Chrome, 3D holographic scenes, cubes, spheres, weather, ' +
  'system statistics, settings, and conversation. The speaker may have a Greek accent.';

/** High-accuracy fallback for imperfect English, using the configured OpenAI-compatible API. */
export async function transcribeCloud(
  pcm: Float32Array,
  apiKey: string,
  baseUrl: string,
): Promise<TranscribeResult> {
  const started = Date.now();
  if (!apiKey) return { ok: false, text: '', ms: 0, error: 'No cloud API key configured' };
  if (pcm.length < 1600) return { ok: false, text: '', ms: 0, error: 'Recording too short' };

  const wav = encodeWav(pcm, 16000);
  const form = new FormData();
  form.append('file', new Blob([wav as unknown as BlobPart], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', CLOUD_STT_MODEL);
  form.append('language', 'en');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  form.append('prompt', TRANSCRIBE_PROMPT);

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(45000),
    });
    const raw = await response.text();
    if (!response.ok) {
      throw new Error(`Cloud transcription failed (${response.status}): ${raw.slice(0, 180)}`);
    }
    let text = '';
    try {
      text = (JSON.parse(raw) as { text?: string }).text ?? '';
    } catch {
      text = raw;
    }
    return { ok: true, text: text.replace(/\s+/g, ' ').trim(), ms: Date.now() - started };
  } catch (err) {
    log('cloud transcription failed', (err as Error).message);
    return {
      ok: false,
      text: '',
      ms: Date.now() - started,
      error: (err as Error).message || 'Cloud transcription failed',
    };
  }
}
