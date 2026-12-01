import { app, dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { SceneModelInfo } from '../shared/types';
import { log } from './logger';

const ALLOWED = new Set(['.glb', '.gltf', '.fbx']);
const TEXTURE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ktx2']);

const MIME_BY_EXT: Record<string, string> = {
  '.bin': 'application/octet-stream',
  '.fbx': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ktx2': 'image/ktx2',
};

function prettyName(value: string): string {
  return value
    .replace(/[-_.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** Find the best model file inside a model folder (prefer self-contained GLB). */
function findModelIn(dir: string, depth = 4): string | null {
  const rank = (ext: string): number => (ext === '.glb' ? 0 : ext === '.gltf' ? 1 : ext === '.fbx' ? 2 : 9);
  let best: { file: string; rank: number; depth: number } | null = null;
  const walk = (current: string, level: number): void => {
    if (level > depth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, level + 1);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!ALLOWED.has(ext)) continue;
      const candidate = { file: path.relative(dir, full), rank: rank(ext), depth: level };
      if (
        !best ||
        candidate.rank < best.rank ||
        (candidate.rank === best.rank && candidate.depth < best.depth)
      ) {
        best = candidate;
      }
    }
  };
  walk(dir, 0);
  return best ? (best as { file: string }).file.replace(/\\/g, '/') : null;
}

export function modelsDir(): string {
  const dir = path.join(app.getPath('userData'), 'models');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function listModelFiles(): SceneModelInfo[] {
  const dir = modelsDir();
  const items: SceneModelInfo[] = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isFile()) {
        if (!ALLOWED.has(path.extname(entry.name).toLowerCase())) continue;
        const stat = fs.statSync(full);
        items.push({
          file: entry.name,
          name: path.parse(entry.name).name,
          size: stat.size,
          updatedAt: stat.mtimeMs,
        });
      } else if (entry.isDirectory()) {
        // Extracted Sketchfab/Megascan style downloads: folder + model + textures.
        const rel = findModelIn(full);
        if (!rel) continue;
        const stat = fs.statSync(path.join(full, rel));
        items.push({
          file: `${entry.name}/${rel}`,
          name: prettyName(entry.name),
          size: stat.size,
          updatedAt: stat.mtimeMs,
        });
      }
    }
  } catch {
    return [];
  }
  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** List texture files that belong to a stored model (for FBX + Substance exports). */
export function listModelTextures(file: unknown): string[] {
  const full = modelFilePath(file);
  if (!full) return [];
  const root = modelsDir();
  const dir = path.dirname(full);
  const folders = [path.join(dir, 'textures'), dir, path.join(path.dirname(dir), 'textures')];
  for (const folder of folders) {
    if (!fs.existsSync(folder)) continue;
    try {
      const names = fs
        .readdirSync(folder)
        .filter((name) => TEXTURE_EXT.has(path.extname(name).toLowerCase()))
        .map((name) => path.relative(root, path.join(folder, name)).replace(/\\/g, '/'));
      if (names.length) return names;
    } catch {
      /* try the next folder */
    }
  }
  return [];
}

/** Resolve a stored file name to a real path, refusing anything outside the models folder. */
export function modelFilePath(file: unknown): string | null {
  if (typeof file !== 'string' || !file) return null;
  const clean = file.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = clean.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  const ext = path.extname(clean).toLowerCase();
  if (!ALLOWED.has(ext) && !TEXTURE_EXT.has(ext) && ext !== '.bin') return null;
  const root = modelsDir();
  const full = path.resolve(root, clean);
  if (!full.startsWith(path.resolve(root) + path.sep)) return null;
  return fs.existsSync(full) ? full : null;
}

export interface ModelImportResult {
  ok: boolean;
  canceled?: boolean;
  file?: string;
  name?: string;
  error?: string;
}

/** Resolve a relative glTF URI inside the model's own folder (blocks ../ escapes). */
function resolveResource(dir: string, uri: string): string | null {
  const clean = decodeURIComponent(uri.split('?')[0].split('#')[0]);
  if (!clean || path.isAbsolute(clean)) return null;
  const full = path.resolve(dir, clean);
  const root = path.resolve(dir) + path.sep;
  return full.startsWith(root) ? full : null;
}

function dataUri(full: string): string {
  const mime = MIME_BY_EXT[path.extname(full).toLowerCase()] ?? 'application/octet-stream';
  return `data:${mime};base64,${fs.readFileSync(full).toString('base64')}`;
}

/**
 * Sketchfab and other tools ship a .gltf plus sibling .bin/texture files. The
 * viewer fetches a single stored file, so bake every external resource into the
 * JSON as a data URI. The result stays a normal .gltf, just self-contained.
 */
export function makeSelfContainedGltf(src: string): { json: string } | { error: string } {
  let doc: {
    buffers?: Array<{ uri?: string }>;
    images?: Array<{ uri?: string }>;
  };
  try {
    doc = JSON.parse(fs.readFileSync(src, 'utf8'));
  } catch {
    return { error: 'That .gltf file could not be read.' };
  }

  const dir = path.dirname(src);
  const external = [...(doc.buffers ?? []), ...(doc.images ?? [])];
  for (const item of external) {
    const uri = item.uri;
    if (typeof uri !== 'string' || !uri || uri.startsWith('data:')) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) {
      return {
        error: 'That model loads files from the internet. Download a .glb (or a self-contained model) instead.',
      };
    }
    const full = resolveResource(dir, uri);
    if (!full || !fs.existsSync(full)) {
      return { error: `The model is missing a file it needs: ${uri}. Extract the whole download and try again.` };
    }
    try {
      item.uri = dataUri(full);
    } catch (err) {
      return { error: `Could not read ${uri}: ${(err as Error).message}` };
    }
  }

  return { json: JSON.stringify(doc) };
}

export async function importModel(): Promise<ModelImportResult> {
  const result = await dialog.showOpenDialog({
    title: 'Import a 3D model',
    buttonLabel: 'Import',
    properties: ['openFile'],
    filters: [
      { name: '3D models (GLB, glTF, FBX)', extensions: ['glb', 'gltf', 'fbx'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };

  const src = result.filePaths[0];
  const ext = path.extname(src).toLowerCase();
  if (!ALLOWED.has(ext)) return { ok: false, error: 'Choose a .glb, .gltf or .fbx file.' };

  const base = path.basename(src).replace(/[^\w.\- ]+/g, '_');
  const dest = path.join(modelsDir(), base);
  try {
    if (ext === '.gltf') {
      const baked = makeSelfContainedGltf(src);
      if ('error' in baked) return { ok: false, error: baked.error };
      fs.writeFileSync(dest, baked.json, 'utf8');
    } else if (path.resolve(src) !== path.resolve(dest)) {
      fs.copyFileSync(src, dest);
    }
    const size = fs.statSync(dest).size;
    log('model imported', base, size);
    return { ok: true, file: base, name: path.parse(base).name };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
