import { app } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TranscribeResult } from '../../shared/types';
import { whisperDir } from '../paths';
import { log } from '../logger';
import { encodeWav, resample } from './wav';

// Priority order matters: current whisper.cpp archives ship `whisper-cli.exe`
// alongside a tiny `main.exe` shim that only prints a deprecation notice.
const BIN_NAMES = ['whisper-cli.exe', 'whisper.exe', 'main.exe'];
const MODEL_ORDER = ['ggml-small.en.bin', 'ggml-base.en.bin', 'ggml-tiny.en.bin', 'ggml-small.bin', 'ggml-base.bin'];
// The deprecation shim is ~27 KB; any usable build is hundreds of KB.
const MIN_BIN_BYTES = 96 * 1024;
const ACCURATE_MODEL = 'ggml-small.en.bin';
const ACCURATE_MODEL_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin';
const STT_PROMPT =
  'Jarvis voice commands about Windows apps, Chrome, 3D holographic scenes, cubes, spheres, weather, ' +
  'system statistics, settings, and conversation. The speaker may have a Greek accent.';

interface Found {
  bin: string;
  model: string;
}

function isRealBinary(file: string): boolean {
  try {
    return fs.statSync(file).size >= MIN_BIN_BYTES;
  } catch {
    return false;
  }
}

function findBinary(dir: string, depth = 3): string | null {
  if (depth < 0) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  // Walk names in priority order rather than trusting directory order.
  for (const name of BIN_NAMES) {
    const hit = entries.find((e) => e.isFile() && e.name.toLowerCase() === name);
    if (!hit) continue;
    const full = path.join(dir, hit.name);
    if (!isRealBinary(full)) {
      log('skipping placeholder whisper binary', full);
      continue;
    }
    return full;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const hit = findBinary(path.join(dir, e.name), depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

function findModel(dir: string, names: string[], depth = 3): string | null {
  if (depth < 0) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const name of names) {
    const hit = entries.find((e) => e.isFile() && e.name.toLowerCase() === name);
    if (hit) return path.join(dir, hit.name);
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const hit = findModel(path.join(dir, e.name), names, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

let cachedFound: Found | null | undefined;

export function findWhisper(force = false): Found | null {
  if (!force && cachedFound !== undefined) return cachedFound;
  const dir = whisperDir();
  const bin = findBinary(dir);
  if (!bin) {
    cachedFound = null;
    return null;
  }
  let model: string | null = null;
  const modelDir = path.join(dir, 'models');
  for (const name of MODEL_ORDER) {
    const p = path.join(modelDir, name);
    if (fs.existsSync(p)) {
      model = p;
      break;
    }
  }
  if (!model) model = findModel(dir, MODEL_ORDER);
  cachedFound = model ? { bin, model } : null;
  return cachedFound;
}

export function whisperStatus(): { installed: boolean; model: string | null } {
  const f = findWhisper();
  return { installed: !!f, model: f ? path.basename(f.model) : null };
}

export function invalidateWhisperCache(): void {
  cachedFound = undefined;
}

export function hasAccurateModel(): boolean {
  const target = path.join(whisperDir(), 'models', ACCURATE_MODEL);
  try {
    return fs.statSync(target).size > 100 * 1024 * 1024;
  } catch {
    return false;
  }
}

/**
 * Download the larger English model (~466 MB) for noticeably better accuracy
 * on accented and non-native speech. The tiny installer still ships base.en
 * so first-run setup stays quick; this is an optional upgrade.
 */
export async function downloadAccurateModel(
  onProgress?: (receivedBytes: number, totalBytes: number) => void,
): Promise<{ ok: boolean; path?: string; error?: string }> {
  const dir = path.join(whisperDir(), 'models');
  const target = path.join(dir, ACCURATE_MODEL);
  if (hasAccurateModel()) return { ok: true, path: target };
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${target}.part`;

  try {
    const response = await fetch(ACCURATE_MODEL_URL, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Jarvis-Desktop/1.0' },
      signal: AbortSignal.timeout(30 * 60 * 1000),
    });
    if (!response.ok || !response.body) {
      throw new Error(`Model download failed (${response.status})`);
    }
    const total = Number(response.headers.get('content-length')) || 0;
    const file = fs.createWriteStream(tmp);
    const reader = response.body.getReader();
    let received = 0;
    let lastTick = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        received += value.byteLength;
        if (!file.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => file.once('drain', () => resolve()));
        }
        const now = Date.now();
        if (now - lastTick > 400) {
          lastTick = now;
          onProgress?.(received, total);
        }
      }
      await new Promise<void>((resolve, reject) => file.end((err?: Error | null) => (err ? reject(err) : resolve())));
    } catch (err) {
      file.destroy();
      throw err;
    }
    const size = fs.statSync(tmp).size;
    if (size < 100 * 1024 * 1024) throw new Error('The model download was incomplete');
    fs.renameSync(tmp, target);
    invalidateWhisperCache();
    log('accurate whisper model installed', target, Math.round(size / 1024 / 1024), 'MB');
    return { ok: true, path: target };
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    log('accurate whisper model download failed', err);
    return { ok: false, error: (err as Error).message };
  }
}

let active: { kill: () => void } | null = null;

export async function transcribe(pcm: Float32Array, sampleRate = 16000): Promise<TranscribeResult> {
  const started = Date.now();
  const found = findWhisper();
  if (!found) {
    return { ok: false, text: '', ms: 0, error: 'Local speech engine is not installed yet (Settings → About → Install).' };
  }
  const audio = sampleRate === 16000 ? pcm : resample(pcm, sampleRate, 16000);
  if (audio.length < 1600) return { ok: false, text: '', ms: 0, error: 'Recording too short' };

  const tmp = path.join(app.getPath('temp'), `jarvis-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.wav`);
  await fsp.writeFile(tmp, encodeWav(audio, 16000));

  const threads = Math.max(2, Math.min(8, os.cpus().length - 1));
  const lang = found.model.includes('.en.') ? 'en' : 'auto';
  const args = [
    '-m',
    found.model,
    '-f',
    tmp,
    '-l',
    lang,
    '-t',
    String(threads),
    // Beam search is markedly more accurate for accented speech than the
    // old greedy setting, and costs only a little extra CPU on short clips.
    '-bs',
    '3',
    '-bo',
    '3',
    '-p',
    STT_PROMPT,
    '-nt',
    '-np',
  ];

  try {
    const raw = await runWhisper(found.bin, args, 90000);
    const text = cleanTranscript(raw);
    return { ok: true, text, ms: Date.now() - started };
  } catch (err) {
    log('whisper failed', err);
    return { ok: false, text: '', ms: Date.now() - started, error: (err as Error).message || 'Speech recognition failed' };
  } finally {
    fsp.unlink(tmp).catch(() => undefined);
    active = null;
  }
}

function runWhisper(bin: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, cwd: path.dirname(bin) },
      (error, stdout, stderr) => {
        if (error) {
          const all = `${stderr || ''}\n${stdout || ''}`;
          const noisy = (l: string) =>
            /deprecat|use 'whisper-cli|examples\/deprecation-warning/i.test(l);
          const detail = all
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l && !noisy(l))
            .slice(-3)
            .join(' ');
          if (!detail && /deprecat/i.test(all)) {
            reject(new Error('Speech engine files are outdated. Reinstall from Settings → About.'));
            return;
          }
          reject(new Error(detail || error.message));
          return;
        }
        resolve(stdout || stderr || '');
      },
    );
    active = { kill: () => child.kill() };
  });
}

export function cancelTranscription(): void {
  active?.kill();
  active = null;
}

const HALLUCINATIONS = [
  'thank you for watching',
  'thanks for watching',
  'thank you.',
  'thanks for watching!',
  'subtitles by',
  'amara.org',
  'you',
  'bye.',
  'okay.',
  'ok.',
];

export function cleanTranscript(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^\[(BLANK_AUDIO|SILENCE|MUSIC|SOUND|NOISE)\]$/i.test(l))
    .map((l) => l.replace(/\[[^\]]{0,40}\]/g, '').replace(/\([^)]{0,40}\)/g, '').trim())
    .filter(Boolean);
  let text = lines.join(' ').replace(/\s+/g, ' ').trim();
  text = text.replace(/^(jarvis[,!.]?\s+)/i, '').trim();
  if (!text) return '';
  const lower = text.toLowerCase().replace(/[.!?]+$/, '').trim();
  if (HALLUCINATIONS.includes(lower) && text.length < 24) return '';
  return text;
}
