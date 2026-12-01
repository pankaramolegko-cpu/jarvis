import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { SetupEvent } from '../shared/types';
import { scriptPath, whisperDir } from './paths';
import { log } from './logger';
import { invalidateWhisperCache, whisperStatus } from './audio/stt';
import { complete } from './llm/client';
import { getApiKey, loadSettings } from './store';

export function ollamaRoot(baseUrl: string): string {
  let u = baseUrl.trim().replace(/\/+$/, '');
  u = u.replace(/\/chat\/completions$/i, '').replace(/\/v1$/i, '');
  return u || 'http://127.0.0.1:11434';
}

export async function ollamaStatus(): Promise<{ reachable: boolean; models: string[] }> {
  const base = ollamaRoot(loadSettings().ai.offline.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const res = await fetch(`${base}/api/tags`, { signal: controller.signal });
    if (!res.ok) return { reachable: false, models: [] };
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    return { reachable: true, models: (data.models ?? []).map((m) => m.name || '').filter(Boolean) };
  } catch {
    return { reachable: false, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function testProvider(kind: 'online' | 'offline'): Promise<{ ok: boolean; message: string; ms: number }> {
  const s = loadSettings();
  const t0 = Date.now();
  try {
    const cfg =
      kind === 'online'
        ? { baseUrl: s.ai.online.baseUrl, model: s.ai.online.model, apiKey: getApiKey(), temperature: 0, timeoutMs: 30000 }
        : { baseUrl: s.ai.offline.baseUrl, model: s.ai.offline.model, temperature: 0, timeoutMs: 45000 };
    if (kind === 'online' && !cfg.apiKey) return { ok: false, message: 'No API key saved yet.', ms: 0 };
    const res = await complete(cfg, [{ role: 'user', content: 'Reply with the single word: OK' }], []);
    const text = res.content.slice(0, 40) || '(empty reply)';
    return { ok: true, message: `Connected to ${s.ai[kind].model}. Reply: ${text}`, ms: Date.now() - t0 };
  } catch (err) {
    const raw = (err as Error).message || 'Unknown error';
    let message = raw.slice(0, 220);
    if (raw.includes('fetch failed')) {
      message =
        kind === 'offline'
          ? 'Cannot reach Ollama at that URL. Is it installed and running?'
          : 'Cannot reach the cloud API. Check your internet connection and base URL.';
    }
    return { ok: false, message, ms: Date.now() - t0 };
  }
}

export function runSetup(kind: 'whisper' | 'ollama', onEvent: (e: SetupEvent) => void): Promise<{ ok: boolean; message: string }> {
  const script = scriptPath(kind === 'whisper' ? 'setup-whisper.ps1' : 'setup-ollama.ps1');
  if (!fs.existsSync(script)) {
    return Promise.resolve({ ok: false, message: `Setup script missing: ${script}` });
  }
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script];
  if (kind === 'whisper') args.push('-Dest', whisperDir());
  else args.push('-Model', loadSettings().ai.offline.model);

  return new Promise((resolve) => {
    onEvent({ kind, line: 'Starting installer…' });
    const child = spawn('powershell.exe', args, { windowsHide: true, cwd: path.dirname(script) });
    let tail = '';
    const handle = (buf: Buffer) => {
      const text = buf.toString('utf8');
      tail = (tail + text).slice(-4000);
      for (const line of text.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean) onEvent({ kind, line: clean });
      }
    };
    child.stdout.on('data', handle);
    child.stderr.on('data', handle);
    child.on('error', (err) => {
      resolve({ ok: false, message: err.message });
    });
    child.on('close', (code) => {
      log(`setup ${kind} exited ${code}`);
      if (kind === 'whisper') invalidateWhisperCache();
      const st = whisperStatus();
      if (kind === 'whisper' && !st.installed) {
        resolve({ ok: false, message: `Installer finished with code ${code}, but the speech engine was not found.` });
        return;
      }
      resolve({
        ok: code === 0,
        message: code === 0 ? `${kind === 'whisper' ? 'Speech engine' : 'Ollama'} ready.` : `Installer exited with code ${code}.`,
      });
    });
  });
}
