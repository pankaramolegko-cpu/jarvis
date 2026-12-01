import { app } from 'electron';
import path from 'node:path';

export function resourceRoot(): string {
  return app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources');
}

export function whisperDir(): string {
  // User data folder: always writable, survives app updates.
  return path.join(app.getPath('userData'), 'whisper');
}

export function dataDir(): string {
  return app.getPath('userData');
}

export function scriptPath(name: string): string {
  return app.isPackaged
    ? path.join(resourceRoot(), 'scripts', name)
    : path.join(app.getAppPath(), 'scripts', name);
}
