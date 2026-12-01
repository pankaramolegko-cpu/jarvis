import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { log } from '../logger';
import { dataDir, scriptPath } from '../paths';

/**
 * JARVIS's own voice: Pocket TTS (MIT, 100M parameters) running fully offline
 * in a small Python environment, cloned from the short clip the user supplied.
 *
 * The Python worker is kept warm so a reply only costs a fraction of its
 * playback time; first use pays a one-off model load.
 */

const SYNTH_TIMEOUT_MS = 60_000;
const READY_TIMEOUT_MS = 120_000;

export interface PocketStatus {
  available: boolean;
  reason?: string;
  python?: string;
  config?: string;
  voice?: string;
}

interface Job {
  resolve: (audio: Buffer) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

let child: ChildProcessWithoutNullStreams | null = null;
let ready: Promise<void> | null = null;
let stdoutBuffer = '';
let stderrTail: string[] = [];
let jobSeq = 0;
let disposed = false;
const jobs = new Map<number, Job>();

function pythonPath(): string {
  return path.join(dataDir(), 'tts-venv', 'Scripts', 'python.exe');
}

function configPath(): string {
  return path.join(dataDir(), 'pocket-tts', 'english.yaml');
}

function voicePath(): string {
  return path.join(dataDir(), 'voices', 'jarvis-reference.wav');
}

/** Everything the worker needs must exist before we try to start it. */
export function pocketStatus(): PocketStatus {
  const python = pythonPath();
  const config = configPath();
  const voice = voicePath();
  const script = scriptPath('pocket-tts-worker.py');
  if (!fs.existsSync(python)) return { available: false, reason: 'Pocket TTS environment is not installed', python, config, voice };
  if (!fs.existsSync(script)) return { available: false, reason: 'Pocket TTS worker script is missing', python, config, voice };
  if (!fs.existsSync(config)) return { available: false, reason: 'Pocket TTS voice model is not installed', python, config, voice };
  if (!fs.existsSync(voice)) return { available: false, reason: 'No voice reference clip was found', python, config, voice };
  return { available: true, python, config, voice };
}

function resetWorker(reason?: string): void {
  const failed = new Error(reason || 'Pocket TTS stopped');
  for (const job of jobs.values()) {
    clearTimeout(job.timer);
    job.reject(failed);
  }
  jobs.clear();
  if (child) {
    const pid = child.pid;
    try {
      child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
    } catch {
      /* already gone */
    }
    try {
      if (process.platform === 'win32' && pid) {
        // The venv launcher starts the real interpreter as a child, so take the
        // whole tree down; otherwise the model would keep running in the dark.
        spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      /* already gone */
    }
  }
  child = null;
  ready = null;
  stdoutBuffer = '';
}

function failAll(reason: string): void {
  const error = new Error(reason);
  for (const job of jobs.values()) {
    clearTimeout(job.timer);
    job.reject(error);
  }
  jobs.clear();
}

function handleLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return;
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return;
  }
  if (message.ready === false) {
    const reason = String(message.error || 'Pocket TTS could not start');
    log('pocket tts unavailable:', reason);
    failAll(reason);
    resetWorker(reason);
    return;
  }
  if (message.ready === true) {
    log('pocket tts ready', message.sampleRate ? `${message.sampleRate} Hz` : '');
    readyResolve?.();
    return;
  }
  const id = Number(message.id);
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  clearTimeout(job.timer);
  if (message.ok && typeof message.audio === 'string') {
    job.resolve(Buffer.from(message.audio, 'base64'));
  } else {
    job.reject(new Error(String(message.error || 'Pocket TTS returned no audio')));
  }
}

let readyResolve: (() => void) | null = null;

function startWorker(): Promise<void> {
  const status = pocketStatus();
  if (!status.available) return Promise.reject(new Error(status.reason || 'Pocket TTS unavailable'));

  stderrTail = [];
  stdoutBuffer = '';
  const proc = spawn(status.python as string, [scriptPath('pocket-tts-worker.py'), status.config as string, status.voice as string], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child = proc;
  disposed = false;

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    let index = stdoutBuffer.indexOf('\n');
    while (index >= 0) {
      const line = stdoutBuffer.slice(0, index);
      stdoutBuffer = stdoutBuffer.slice(index + 1);
      handleLine(line);
      index = stdoutBuffer.indexOf('\n');
    }
  });

  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk: string) => {
    const lines = chunk.split(/\r?\n/).filter(Boolean);
    stderrTail.push(...lines);
    if (stderrTail.length > 40) stderrTail = stderrTail.slice(-40);
  });

  proc.on('error', (err) => {
    log('pocket tts spawn failed', err.message);
    failAll(err.message);
    if (child === proc) resetWorker(err.message);
  });

  proc.on('exit', (code, signal) => {
    if (child !== proc) return;
    const detail = stderrTail.slice(-3).join(' | ');
    const reason = `Pocket TTS exited (${signal || code})${detail ? `: ${detail}` : ''}`;
    if (!disposed) log('pocket tts stopped', reason);
    failAll(reason);
    child = null;
    ready = null;
    readyResolve = null;
  });

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (err?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      readyResolve = null;
      if (err) reject(err);
      else resolve();
    };
    readyResolve = () => settle();
    const timer = setTimeout(() => {
      settle(new Error('Pocket TTS start timed out'));
      if (child === proc) resetWorker('Pocket TTS start timed out');
    }, READY_TIMEOUT_MS);
    proc.once('exit', (code, signal) => {
      settle(new Error(`Pocket TTS exited (${signal || code})`));
    });
  });
}

function ensureWorker(): Promise<void> {
  if (ready) return ready;
  ready = startWorker();
  ready.catch(() => {
    ready = null;
  });
  return ready;
}

/** Start the model in the background so the first reply is not delayed. */
export function prewarmPocket(): void {
  if (!pocketStatus().available) return;
  ensureWorker().catch((err: Error) => log('pocket tts prewarm failed', err.message));
}

/** Speak one line; returns a complete 24 kHz mono WAV file. */
export async function synthesizePocket(text: string): Promise<Buffer> {
  await ensureWorker();
  const proc = child;
  if (!proc) throw new Error('Pocket TTS is not running');
  const id = ++jobSeq;
  return new Promise<Buffer>((resolve, reject) => {
    const timer = setTimeout(() => {
      jobs.delete(id);
      reject(new Error('Pocket TTS timed out'));
    }, SYNTH_TIMEOUT_MS);
    jobs.set(id, { resolve, reject, timer });
    try {
      proc.stdin.write(JSON.stringify({ id, text }) + '\n');
    } catch (err) {
      jobs.delete(id);
      clearTimeout(timer);
      reject(err as Error);
    }
  });
}

/**
 * Barge-in: if a line is still being generated, stop it (the only way to
 * interrupt the Python model) and free the worker. When nothing is generating
 * we keep the model warm so the next reply starts instantly.
 */
export function cancelPocketSynthesis(): void {
  if (jobs.size === 0) return;
  disposed = true;
  resetWorker('Speech cancelled');
}

export function disposePocket(): void {
  disposed = true;
  resetWorker('Jarvis shutting down');
}
