import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

let logFile = '';
let logDir = '';
let consoleBroken = false;
let writes = 0;

const MAX_BYTES = 8 * 1024 * 1024;

function rotate(): void {
  if (!logFile || !logDir) return;
  try {
    if (!fs.existsSync(logFile) || fs.statSync(logFile).size < MAX_BYTES) return;
    fs.renameSync(logFile, path.join(logDir, 'jarvis.old.log'));
  } catch {
    /* ignore — keep appending rather than losing the line */
  }
}

export function initLogger(): void {
  try {
    logDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    logFile = path.join(logDir, 'jarvis.log');
    rotate();
    // A detached launch can leave stdout pointing at a closed pipe. Without
    // this guard every log line raises EPIPE, the uncaughtException handler
    // logs the failure, and the app spins writing megabytes of stack traces.
    process.stdout.on('error', () => {
      consoleBroken = true;
    });
    process.stderr.on('error', () => {
      consoleBroken = true;
    });
  } catch {
    logFile = '';
    logDir = '';
  }
}

export function log(...args: unknown[]): void {
  const line = `[${new Date().toISOString()}] ${args
    .map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.stack || a.message : JSON.stringify(a)))
    .join(' ')}`;
  if (!consoleBroken) {
    try {
      // eslint-disable-next-line no-console
      console.log(line);
    } catch {
      consoleBroken = true;
    }
  }
  if (logFile) {
    try {
      fs.appendFileSync(logFile, line + '\n');
      writes += 1;
      if (writes % 250 === 0) rotate();
    } catch {
      /* ignore */
    }
  }
}
