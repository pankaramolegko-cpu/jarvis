import fs from 'node:fs';
import path from 'node:path';
import type {
  SceneDocument,
  SceneListItem,
  SceneModel,
  SceneObject,
  SceneSaveResult,
  SceneShape,
  SuitFocus,
  Vec3,
} from '../shared/types';
import { log } from './logger';
import { dataDir } from './paths';

const SHAPES: SceneShape[] = [
  'box',
  'sphere',
  'capsule',
  'cylinder',
  'cone',
  'torus',
  'torusKnot',
  'plane',
  'ring',
  'icosahedron',
  'octahedron',
  'dodecahedron',
  'wedge',
];

const MAX_OBJECTS = 160;

const SUIT_FOCUS: SuitFocus[] = ['full', 'head', 'torso', 'pelvis', 'arms', 'hands', 'legs', 'feet'];

const num = (value: unknown, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

function vec3(value: unknown, fallback: Vec3): Vec3 {
  if (!Array.isArray(value)) return fallback;
  return [
    Math.max(-60, Math.min(60, num(value[0], fallback[0]))),
    Math.max(-60, Math.min(60, num(value[1], fallback[1]))),
    Math.max(-60, Math.min(60, num(value[2], fallback[2]))),
  ];
}

function color(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text;
  if (/^(rgb|hsl)a?\([\d\s.,%]+\)$/i.test(text)) return text;
  const named: Record<string, string> = {
    red: '#ff5c78',
    crimson: '#dc2626',
    maroon: '#7f1d1d',
    scarlet: '#dc2626',
    blue: '#38bdf8',
    navy: '#1e3a8a',
    navyblue: '#1e3a8a',
    azure: '#0ea5e9',
    sky: '#38bdf8',
    cyan: '#38d3ff',
    teal: '#2dd4bf',
    turquoise: '#2dd4bf',
    green: '#3ee0a1',
    lime: '#a3e635',
    emerald: '#10b981',
    olive: '#65a30d',
    yellow: '#facc15',
    gold: '#ffc35c',
    amber: '#f59e0b',
    orange: '#fb923c',
    purple: '#a78bfa',
    violet: '#8b5cf6',
    indigo: '#6366f1',
    pink: '#f472b6',
    magenta: '#e879f9',
    white: '#f8fafc',
    silver: '#cbd5e1',
    grey: '#94a3b8',
    gray: '#94a3b8',
    black: '#0b1220',
    brown: '#92400e',
    bronze: '#b45309',
    copper: '#c2410c',
    tan: '#d2b48c',
    beige: '#f5f5dc',
    coral: '#fb7185',
    salmon: '#fa8072',
    ruby: '#e11d48',
    sapphire: '#2563eb',
    darkred: '#991b1b',
    darkblue: '#1e40af',
    darkgreen: '#166534',
    darkyellow: '#a16207',
    darkpurple: '#6b21a8',
    darkorange: '#c2410c',
    darkcyan: '#0e7490',
    darkmagenta: '#a21caf',
    darkgray: '#374151',
    darkgrey: '#374151',
    darkslategrey: '#334155',
    darkslategray: '#334155',
    lightred: '#fca5a5',
    lightblue: '#93c5fd',
    lightgreen: '#86efac',
    lightyellow: '#fef08a',
    lightpurple: '#d8b4fe',
    lightorange: '#fdba74',
    lightcyan: '#a5f3fc',
    lightmagenta: '#f5d0fe',
    lightgray: '#d1d5db',
    lightgrey: '#d1d5db',
    lightslategrey: '#94a3b8',
    lightslategray: '#94a3b8',
  };
  return named[text.toLowerCase().replace(/[\s_-]+/g, '')] ?? named[text.toLowerCase()] ?? fallback;
}

function sanitizeObject(raw: unknown, index: number): SceneObject {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const requested = typeof input.type === 'string' ? input.type : 'box';
  const type = (SHAPES.includes(requested as SceneShape) ? requested : 'box') as SceneShape;
  const id =
    typeof input.id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(input.id)
      ? input.id
      : `object-${index + 1}`;
  const out: SceneObject = {
    id,
    type,
    color: color(input.color, '#38d3ff'),
    position: vec3(input.position, [0, 0, 0]),
    rotation: vec3(input.rotation, [0, 0, 0]),
    scale: vec3(input.scale, [1, 1, 1]).map((v) => Math.max(0.02, Math.min(20, v))) as Vec3,
    metalness: Math.max(0, Math.min(1, num(input.metalness, 0.45))),
    roughness: Math.max(0, Math.min(1, num(input.roughness, 0.3))),
    emissiveIntensity: Math.max(0, Math.min(3, num(input.emissiveIntensity, 0.35))),
    opacity: Math.max(0.05, Math.min(1, num(input.opacity, 1))),
    wireframe: input.wireframe === true,
  };
  if (typeof input.label === 'string') out.label = input.label.slice(0, 40);
  if (input.emissive !== undefined) out.emissive = color(input.emissive, out.color || '#38d3ff');
  if (input.spin !== undefined) out.spin = vec3(input.spin, [0, 0, 0]);
  if (input.edges === false) out.edges = false;
  return out;
}

export function sanitizeScene(raw: unknown, fallbackName = 'Untitled scene'): SceneDocument {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const hasObjects = Array.isArray(input.objects);
  const objectsRaw = hasObjects ? (input.objects as unknown[]) : [];
  const objects = objectsRaw.slice(0, MAX_OBJECTS).map((item, index) => sanitizeObject(item, index));
  const cameraRaw = (input.camera && typeof input.camera === 'object' ? input.camera : {}) as Record<string, unknown>;
  const camera =
    cameraRaw.position || cameraRaw.target
      ? {
          position: cameraRaw.position ? vec3(cameraRaw.position, [5, 4, 7]) : undefined,
          target: cameraRaw.target ? vec3(cameraRaw.target, [0, 0, 0]) : undefined,
        }
      : undefined;
  const modelRaw = (input.model && typeof input.model === 'object' ? input.model : null) as Record<
    string,
    unknown
  > | null;
  const modelFile =
    modelRaw && typeof modelRaw.file === 'string'
      ? modelRaw.file
          .replace(/\\/g, '/')
          .split('/')
          .filter((part) => part && part !== '.' && part !== '..')
          .join('/')
          .slice(0, 160)
      : '';
  const model: SceneModel | undefined =
    modelFile && /\.(glb|gltf|fbx)$/i.test(modelFile)
      ? {
          file: modelFile,
          name:
            typeof modelRaw?.name === 'string' && modelRaw.name.trim()
              ? modelRaw.name.trim().slice(0, 60)
              : path.parse(modelFile).name,
          scale: Math.max(0.1, Math.min(5, num(modelRaw?.scale, 1))),
          rotationY: Math.max(-Math.PI * 4, Math.min(Math.PI * 4, num(modelRaw?.rotationY, 0))),
          tint: typeof modelRaw?.tint === 'string' && /^#[0-9a-f]{6}$/i.test(modelRaw.tint)
            ? modelRaw.tint
            : undefined,
          focus: SUIT_FOCUS.includes(modelRaw?.focus as SuitFocus)
            ? (modelRaw?.focus as SuitFocus)
            : undefined,
        }
      : undefined;
  return {
    version: 1,
    name:
      (typeof input.name === 'string' && input.name.trim().slice(0, 60)) ||
      (typeof input.description === 'string' && input.description.trim().slice(0, 60)) ||
      fallbackName,
    description:
      typeof input.description === 'string' ? input.description.trim().slice(0, 240) : undefined,
    background: color(input.background, '#050b16'),
    objects: hasObjects ? objects : [sanitizeObject({ type: 'box', color: '#38d3ff' }, 0)],
    model,
    camera,
    autoRotate: input.autoRotate !== false,
    savedAt: typeof input.savedAt === 'string' ? input.savedAt : undefined,
  };
}

function sceneDir(): string {
  const dir = path.join(dataDir(), 'scenes');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function safeSceneName(name: unknown): string {
  const clean = String(name ?? '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return clean || 'Untitled scene';
}

function fileNameFor(name: string): string {
  const slug = safeSceneName(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${slug || 'scene'}.json`;
}

export function saveScene(doc: unknown, name?: unknown): SceneSaveResult {
  try {
    const finalName = safeSceneName(name || (doc as { name?: string })?.name || 'Untitled scene');
    const scene = sanitizeScene(doc, finalName);
    scene.name = finalName;
    scene.savedAt = new Date().toISOString();
    const file = path.join(sceneDir(), fileNameFor(finalName));
    fs.writeFileSync(file, JSON.stringify(scene, null, 2), 'utf8');
    log('scene saved', file, scene.objects.length, 'objects');
    return { ok: true, name: scene.name, path: file };
  } catch (err) {
    log('scene save failed', err);
    return { ok: false, error: (err as Error).message };
  }
}

export function listScenes(): SceneListItem[] {
  const dir = sceneDir();
  const items: SceneListItem[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, entry.name), 'utf8')) as SceneDocument;
      items.push({
        name: raw.name || entry.name.replace(/\.json$/i, ''),
        savedAt: raw.savedAt || fs.statSync(path.join(dir, entry.name)).mtime.toISOString(),
        objects: Array.isArray(raw.objects) ? raw.objects.length : 0,
      });
    } catch {
      /* ignore invalid scene files */
    }
  }
  return items.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export function loadScene(name: unknown): { ok: boolean; doc?: SceneDocument; error?: string } {
  try {
    const dir = sceneDir();
    const direct = path.join(dir, fileNameFor(safeSceneName(name)));
    const file = fs.existsSync(direct)
      ? direct
      : fs
          .readdirSync(dir)
          .map((entry) => path.join(dir, entry))
          .find((entry) => {
            try {
              const raw = JSON.parse(fs.readFileSync(entry, 'utf8')) as SceneDocument;
              return raw.name?.toLowerCase() === String(name).toLowerCase();
            } catch {
              return false;
            }
          });
    if (!file) return { ok: false, error: 'Scene not found' };
    const doc = sanitizeScene(JSON.parse(fs.readFileSync(file, 'utf8')), String(name));
    return { ok: true, doc };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export function deleteScene(name: unknown): { ok: boolean; error?: string } {
  try {
    const dir = sceneDir();
    const file = path.join(dir, fileNameFor(safeSceneName(name)));
    if (!fs.existsSync(file)) return { ok: false, error: 'Scene not found' };
    fs.unlinkSync(file);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
