import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { parseSuitFocus, SuitMask, SUIT_FOCUS_LABEL, wantsGhostRest } from './suitParts';
import type {
  SceneDocument,
  SceneEvent,
  SceneListItem,
  SceneModelInfo,
  SceneObject,
  ScenePatch,
  SceneShape,
  SceneSaveResult,
  SuitFocus,
  Vec3,
} from '../shared/types';

interface SceneViewOptions {
  onToast?: (message: string, bad?: boolean) => void;
}

const SHAPE_WORDS: Array<{ pattern: RegExp; shape: SceneShape }> = [
  { pattern: /\b(cubes?|box(es)?)\b/, shape: 'box' },
  { pattern: /\b(spheres?|balls?|globes?)\b/, shape: 'sphere' },
  { pattern: /\b(cylinders?|tubes?|pipes?)\b/, shape: 'cylinder' },
  { pattern: /\b(cones?|pyramids?)\b/, shape: 'cone' },
  { pattern: /\b(torus|donuts?|doughnuts?|rings?)\b/, shape: 'torus' },
  { pattern: /\b(torus ?knots?|knots?)\b/, shape: 'torusKnot' },
  { pattern: /\b(planes?|floors?|platforms?)\b/, shape: 'plane' },
  { pattern: /\b(icosahedrons?|d20s?)\b/, shape: 'icosahedron' },
  { pattern: /\b(octahedrons?|diamonds?)\b/, shape: 'octahedron' },
  { pattern: /\b(dodecahedrons?|d12s?)\b/, shape: 'dodecahedron' },
];

const COLOR_WORDS = [
  'red',
  'blue',
  'cyan',
  'teal',
  'green',
  'lime',
  'yellow',
  'gold',
  'orange',
  'purple',
  'violet',
  'pink',
  'magenta',
  'white',
  'silver',
  'grey',
  'gray',
  'black',
  // Additional colors for realistic models
  'maroon',
  'navy',
  'olive',
  'teal',
  'navyblue',
  'indigo',
  'coral',
  'salmon',
  'darkred',
  'darkblue',
  'darkgreen',
  'darkyellow',
  'darkpurple',
  'darkorange',
  'darkcyan',
  'darkmagenta',
  'lightred',
  'lightblue',
  'lightgreen',
  'lightyellow',
  'lightpurple',
  'lightorange',
  'lightcyan',
  'lightmagenta',
  'darkslategrey',
  'lightslategrey',
  'darkgray',
  'lightgray',
];

const PALETTE = [
  '#38d3ff',  // Bright cyan
  '#a78bfa',  // Purple
  '#3ee0a1',  // Green
  '#ffc35c',  // Gold/Yellow
  '#ff5c78',  // Pink/Red
  '#f472b6',  // Magenta
  '#ef4444',  // Red (for Iron Man)
  '#3b82f6',  // Blue (for phone)
  '#22c55e',  // Green (for tree)
  '#eab308',  // Amber (for car)
  '#64748b',  // Slate gray (for robot)
  '#1a202c',  // Dark gray (for ship/vehicle)
  '#4b5563',  // Gray
  '#9ca3af',  // Light gray
];

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

function num(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function vec(value: unknown, fallback: Vec3): Vec3 {
  if (!Array.isArray(value)) return fallback;
  return [num(value[0], fallback[0]), num(value[1], fallback[1]), num(value[2], fallback[2])];
}

function cloneDoc(doc: SceneDocument): SceneDocument {
  return JSON.parse(JSON.stringify(doc)) as SceneDocument;
}

function parseShapes(text: string): SceneShape[] {
  const found: SceneShape[] = [];
  for (const entry of SHAPE_WORDS) {
    if (entry.pattern.test(text) && !found.includes(entry.shape)) found.push(entry.shape);
  }
  return found;
}

function parseColor(text: string): string | null {
  return COLOR_WORDS.find((word) => new RegExp(`\\b${word}\\b`, 'i').test(text)) ?? null;
}

function defaultRotation(type: SceneShape): Vec3 {
  return type === 'plane' ? [-Math.PI / 2, 0, 0] : [0, 0, 0];
}

function makeObject(shape: SceneShape, index: number, color: string, position?: Vec3, scale?: Vec3, variantId?: string): SceneObject {
  const baseScale = scale ?? [1, 1, 1];
  return {
    id: `${shape}-${Date.now().toString(36)}-${index}-${variantId || ''}`.replace(/-+/g, '-'),
    type: shape,
    color,
    position: position ?? [0, 0, 0],
    rotation: defaultRotation(shape),
    scale: baseScale,
    metalness: 0.5,
    roughness: 0.28,
    emissive: color,
    emissiveIntensity: 0.3,
    opacity: 1,
  };
}

/* ------------------------------------------------------------------ */
/* procedural model library                                            */
/* ------------------------------------------------------------------ */

interface BuildContext {
  subject: string;
  primary: string;
  accent: string;
  scale: number;
}

interface BuiltModel {
  name: string;
  kind: string;
  objects: SceneObject[];
}

type PartOptions = Partial<
  Pick<
    SceneObject,
    | 'metalness'
    | 'roughness'
    | 'emissive'
    | 'emissiveIntensity'
    | 'opacity'
    | 'label'
    | 'wireframe'
    | 'edges'
  >
>;

type AddPart = (
  shape: SceneShape,
  color: string,
  position: Vec3,
  scale: Vec3,
  rotation?: Vec3,
  options?: PartOptions,
) => void;

let partSeq = 0;

function scaleVec(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function part(
  shape: SceneShape,
  color: string,
  position: Vec3,
  scale: Vec3,
  rotation?: Vec3,
  options: PartOptions = {},
): SceneObject {
  partSeq += 1;
  const label = options.label ?? '';
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 16) || shape;
  const object: SceneObject = {
    id: `${slug}-${Date.now().toString(36)}-${partSeq}`.slice(0, 40),
    type: shape,
    label: label || undefined,
    color,
    position,
    rotation: rotation ?? defaultRotation(shape),
    scale,
    metalness: options.metalness ?? 0.55,
    roughness: options.roughness ?? 0.32,
    opacity: options.opacity ?? 1,
    wireframe: options.wireframe,
    edges: options.edges ?? false,
  };
  if (options.emissive) {
    object.emissive = options.emissive;
    object.emissiveIntensity = options.emissiveIntensity ?? 1.2;
  }
  return object;
}

/** Build a model by describing parts in local units; the overall size scales here. */
function buildParts(ctx: BuildContext, draw: (add: AddPart) => void): SceneObject[] {
  const parts: SceneObject[] = [];
  const add: AddPart = (shape, color, position, scale, rotation, options) => {
    parts.push(
      part(shape, color, scaleVec(position, ctx.scale), scaleVec(scale, ctx.scale), rotation, options),
    );
  };
  draw(add);
  return parts;
}

const FINISH_METAL: PartOptions = { metalness: 0.92, roughness: 0.24, emissiveIntensity: 0.08 };
const FINISH_SOFT: PartOptions = { metalness: 0.18, roughness: 0.72, emissiveIntensity: 0.12 };
const GLASS_DARK = '#0f172a';
const GLOW_BLUE = '#9ff6ff';
const GLOW_AMBER = '#ffd27a';

/* ---------------- characters ---------------- */

function buildArmoredSuit(ctx: BuildContext): SceneObject[] {
  const red = ctx.primary;
  const redDeep = shadeHex(red, -0.26);
  const redDark = shadeHex(red, -0.45);
  const gold = ctx.accent;
  const goldDark = shadeHex(gold, -0.34);
  const under = '#0d1219';
  const ice = '#eafcff';
  const core = '#a8f0ff';

  const RED: PartOptions = { metalness: 0.9, roughness: 0.26 };
  const RED_DEEP: PartOptions = { metalness: 0.88, roughness: 0.32 };
  const RED_DARK: PartOptions = { metalness: 0.82, roughness: 0.42 };
  const GOLD: PartOptions = { metalness: 1, roughness: 0.2 };
  const GOLD_DARK: PartOptions = { metalness: 1, roughness: 0.34 };
  const DARK: PartOptions = { metalness: 0.55, roughness: 0.52 };
  const GLOW: PartOptions = { metalness: 0.2, roughness: 0.3, emissive: ice, emissiveIntensity: 2.4 };
  const CORE: PartOptions = { metalness: 0.2, roughness: 0.25, emissive: core, emissiveIntensity: 3 };
  const THRUSTER: PartOptions = { metalness: 0.4, roughness: 0.35, emissive: '#ffc46b', emissiveIntensity: 2.2 };

  return buildParts(ctx, (add) => {
    /* ---------------- head ---------------- */
    add('cylinder', under, [0, 2.7, 0], [0.15, 0.17, 0.15], undefined, { ...DARK, label: 'Neck' });
    add('box', red, [0, 2.98, -0.01], [0.46, 0.34, 0.46], undefined, { ...RED, label: 'Helmet' });
    add('sphere', redDeep, [0, 2.95, -0.1], [0.22, 0.21, 0.2], undefined, {
      ...RED_DEEP,
      label: 'Helmet back',
    });
    add('wedge', red, [0, 2.81, -0.01], [0.45, 0.14, 0.45], undefined, { ...RED, label: 'Helmet jaw' });
    add('box', red, [0, 3.16, -0.02], [0.34, 0.06, 0.38], undefined, { ...RED, label: 'Helmet crown' });
    add('wedge', gold, [0, 2.99, 0.195], [0.34, 0.35, 0.13], undefined, {
      ...GOLD,
      label: 'Faceplate',
    });
    add('wedge', gold, [0, 2.83, 0.185], [0.24, 0.13, 0.14], undefined, { ...GOLD, label: 'Jaw guard' });
    add('box', ice, [-0.093, 3.0, 0.263], [0.1, 0.026, 0.014], [0, 0, -0.2], {
      ...GLOW,
      label: 'Left eye',
    });
    add('box', ice, [0.093, 3.0, 0.263], [0.1, 0.026, 0.014], [0, 0, 0.2], {
      ...GLOW,
      label: 'Right eye',
    });
    add('box', redDark, [0, 3.06, 0.245], [0.31, 0.022, 0.018], undefined, {
      ...RED_DARK,
      label: 'Helmet brow',
    });
    add('box', under, [-0.045, 2.775, 0.247], [0.032, 0.014, 0.012], undefined, {
      ...DARK,
      label: 'Chin vent L',
    });
    add('box', under, [0.045, 2.775, 0.247], [0.032, 0.014, 0.012], undefined, {
      ...DARK,
      label: 'Chin vent R',
    });
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'L' : 'R';
      add('box', redDark, [side * 0.238, 2.98, 0], [0.045, 0.22, 0.28], [0, side * 0.06, 0], {
        ...RED_DARK,
        label: `${tag} ear plate`,
      });
      add('box', red, [side * 0.185, 2.86, 0.17], [0.06, 0.16, 0.15], [0, side * 0.12, 0], {
        ...RED,
        label: `${tag} cheek guard`,
      });
      add('box', redDeep, [side * 0.2, 3.05, 0.13], [0.028, 0.12, 0.18], [0, side * 0.1, 0], {
        ...RED_DEEP,
        label: `${tag} temple plate`,
      });
    }

    /* ---------------- collar ---------------- */
    add('cylinder', redDeep, [0, 2.66, 0], [0.2, 0.09, 0.2], undefined, { ...RED_DEEP, label: 'Collar' });
    add('torus', gold, [0, 2.7, 0], [0.16, 0.16, 0.16], undefined, { ...GOLD, label: 'Collar ring' });
    add('box', gold, [0, 2.68, 0.13], [0.18, 0.05, 0.08], undefined, { ...GOLD, label: 'Collar trim' });

    /* ---------------- torso ---------------- */
    add('wedge', redDeep, [0, 2.28, 0], [0.88, 0.52, 0.46], undefined, { ...RED_DEEP, label: 'Chest' });
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'L' : 'R';
      add('wedge', red, [side * 0.2, 2.35, 0.09], [0.4, 0.3, 0.26], [0, side * 0.1, side * -0.06], {
        ...RED,
        label: `${tag} pectoral`,
      });
      add('sphere', redDark, [side * 0.43, 2.44, 0], [0.16, 0.16, 0.16], undefined, {
        ...RED_DARK,
        label: `${tag} shoulder socket`,
      });
      add('box', red, [side * 0.41, 2.18, 0], [0.14, 0.34, 0.36], [0, 0, side * 0.05], {
        ...RED,
        label: `${tag} side torso`,
      });
      add('box', gold, [side * 0.27, 2.5, 0.11], [0.24, 0.045, 0.1], [0, 0, side * 0.14], {
        ...GOLD,
        label: `${tag} collar bone`,
      });
      add('box', gold, [side * 0.2, 2.13, 0.19], [0.18, 0.075, 0.05], [0, side * 0.12, 0], {
        ...GOLD,
        label: `${tag} rib plate`,
      });
      add('box', goldDark, [side * 0.33, 2.22, 0.15], [0.045, 0.12, 0.07], undefined, {
        ...GOLD_DARK,
        label: `${tag} chest vent`,
      });
      add('box', redDark, [side * 0.29, 1.92, 0.05], [0.07, 0.24, 0.26], undefined, {
        ...RED_DARK,
        label: `${tag} ab side`,
      });
    }
    add('wedge', gold, [0, 2.34, 0.19], [0.22, 0.32, 0.1], undefined, { ...GOLD, label: 'Sternum' });
    add('torus', gold, [0, 2.34, 0.268], [0.095, 0.095, 0.095], undefined, { ...GOLD, label: 'Reactor ring' });
    add('sphere', core, [0, 2.34, 0.283], [0.055, 0.055, 0.03], undefined, { ...CORE, label: 'Arc reactor' });
    add('wedge', redDeep, [0, 2.02, 0.01], [0.6, 0.18, 0.38], undefined, { ...RED_DEEP, label: 'Upper abdomen' });
    add('wedge', red, [0, 1.9, 0.02], [0.54, 0.14, 0.34], undefined, { ...RED, label: 'Mid abdomen' });
    add('wedge', redDeep, [0, 1.79, 0.01], [0.48, 0.12, 0.3], undefined, { ...RED_DEEP, label: 'Lower abdomen' });
    add('cylinder', under, [0, 1.68, 0], [0.17, 0.12, 0.17], undefined, { ...DARK, label: 'Waist under-suit' });
    add('box', redDeep, [0, 2.28, -0.2], [0.72, 0.5, 0.12], undefined, { ...RED_DEEP, label: 'Back plate' });
    add('box', gold, [0, 2.2, -0.27], [0.13, 0.4, 0.06], undefined, { ...GOLD, label: 'Spine' });
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'L' : 'R';
      add('box', gold, [side * 0.34, 2.05, -0.24], [0.2, 0.3, 0.05], [0, side * -0.16, side * 0.08], {
        ...GOLD,
        label: `${tag} back flap`,
      });
      add('sphere', '#ffc46b', [side * 0.24, 1.98, -0.28], [0.075, 0.075, 0.035], undefined, {
        ...THRUSTER,
        label: `${tag} thruster`,
      });
    }

    /* ---------------- pelvis ---------------- */
    add('wedge', red, [0, 1.52, 0], [0.68, 0.28, 0.4], undefined, { ...RED, label: 'Pelvis' });
    add('box', gold, [0, 1.63, 0], [0.64, 0.06, 0.42], undefined, { ...GOLD, label: 'Belt' });
    add('wedge', gold, [0, 1.43, 0.13], [0.2, 0.2, 0.14], undefined, { ...GOLD, label: 'Codpiece' });
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'L' : 'R';
      add('box', red, [side * 0.32, 1.5, 0], [0.18, 0.24, 0.38], [0, 0, side * 0.1], {
        ...RED,
        label: `${tag} hip plate`,
      });
      add('box', gold, [side * 0.31, 1.58, 0.15], [0.09, 0.035, 0.06], undefined, {
        ...GOLD,
        label: `${tag} hip trim`,
      });
      add('sphere', redDark, [side * 0.21, 1.44, 0], [0.13, 0.13, 0.13], undefined, {
        ...RED_DARK,
        label: `${tag} hip joint`,
      });
    }

    /* ---------------- arms ---------------- */
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'L' : 'R';
      add('sphere', redDark, [side * 0.46, 2.44, 0], [0.17, 0.17, 0.17], undefined, {
        ...RED_DARK,
        label: `${tag} deltoid`,
      });
      add('box', red, [side * 0.58, 2.46, 0], [0.36, 0.3, 0.44], [0, 0, side * 0.2], {
        ...RED,
        label: `${tag} pauldron`,
      });
      add('box', gold, [side * 0.6, 2.6, 0], [0.3, 0.06, 0.4], [0, 0, side * 0.2], {
        ...GOLD,
        label: `${tag} pauldron rim`,
      });
      add('capsule', red, [side * 0.61, 2.18, 0], [0.16, 0.19, 0.16], [0, 0, side * 0.05], {
        ...RED,
        label: `${tag} upper arm`,
      });
      add('box', gold, [side * 0.62, 2.22, 0.1], [0.13, 0.14, 0.055], undefined, {
        ...GOLD,
        label: `${tag} bicep plate`,
      });
      add('sphere', redDark, [side * 0.62, 1.98, 0], [0.125, 0.125, 0.125], undefined, {
        ...RED_DARK,
        label: `${tag} elbow`,
      });
      add('box', gold, [side * 0.62, 1.98, 0.1], [0.1, 0.09, 0.05], undefined, {
        ...GOLD,
        label: `${tag} elbow cap`,
      });
      add('capsule', red, [side * 0.62, 1.81, 0], [0.17, 0.17, 0.17], [0, 0, side * 0.03], {
        ...RED,
        label: `${tag} forearm`,
      });
      add('wedge', gold, [side * 0.62, 1.82, 0.125], [0.15, 0.24, 0.055], undefined, {
        ...GOLD,
        label: `${tag} forearm plate`,
      });
      add('box', gold, [side * 0.625, 1.65, 0], [0.17, 0.045, 0.2], undefined, {
        ...GOLD,
        label: `${tag} wrist band`,
      });
      add('box', red, [side * 0.63, 1.56, 0.01], [0.2, 0.15, 0.24], undefined, {
        ...RED,
        label: `${tag} gauntlet`,
      });
      add('box', gold, [side * 0.63, 1.55, 0.11], [0.15, 0.09, 0.06], undefined, {
        ...GOLD,
        label: `${tag} knuckle plate`,
      });
      add('box', redDark, [side * 0.63, 1.46, 0.02], [0.16, 0.12, 0.19], undefined, {
        ...RED_DARK,
        label: `${tag} hand`,
      });
      add('box', gold, [side * 0.63, 1.483, 0.125], [0.14, 0.022, 0.045], undefined, {
        ...GOLD,
        label: `${tag} knuckle ridge`,
      });
      for (let f = 0; f < 4; f += 1) {
        add('box', redDark, [side * 0.63 + (f - 1.5) * 0.037, 1.445, 0.155], [0.028, 0.04, 0.085], undefined, {
          ...RED_DARK,
          label: `${tag} finger ${f + 1}`,
        });
      }
      add('box', redDark, [side * 0.555, 1.44, 0.095], [0.03, 0.045, 0.06], [0, side * 0.3, 0], {
        ...RED_DARK,
        label: `${tag} thumb`,
      });
      add('sphere', core, [side * 0.63, 1.47, 0.115], [0.05, 0.05, 0.028], undefined, {
        ...CORE,
        label: `${tag} repulsor`,
      });
    }

    /* ---------------- legs ---------------- */
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'L' : 'R';
      add('capsule', red, [side * 0.21, 1.18, 0], [0.2, 0.26, 0.2], undefined, {
        ...RED,
        label: `${tag} thigh`,
      });
      add('wedge', red, [side * 0.21, 1.2, 0.12], [0.27, 0.34, 0.1], undefined, {
        ...RED,
        label: `${tag} thigh plate`,
      });
      add('box', goldDark, [side * 0.21, 1.23, 0.18], [0.09, 0.18, 0.035], undefined, {
        ...GOLD_DARK,
        label: `${tag} thigh stripe`,
      });
      add('box', under, [side * 0.21, 1.2, 0.174], [0.016, 0.26, 0.012], undefined, {
        ...DARK,
        label: `${tag} thigh seam`,
      });
      add('sphere', red, [side * 0.21, 0.88, 0.01], [0.13, 0.13, 0.135], undefined, {
        ...RED,
        label: `${tag} knee`,
      });
      add('box', gold, [side * 0.21, 0.89, 0.115], [0.12, 0.1, 0.05], undefined, {
        ...GOLD,
        label: `${tag} knee cap`,
      });
      add('capsule', red, [side * 0.21, 0.62, 0], [0.17, 0.25, 0.17], undefined, {
        ...RED,
        label: `${tag} shin`,
      });
      add('wedge', gold, [side * 0.21, 0.64, 0.11], [0.15, 0.26, 0.06], undefined, {
        ...GOLD,
        label: `${tag} shin plate`,
      });
      add('box', redDark, [side * 0.21, 0.62, -0.1], [0.15, 0.2, 0.1], undefined, {
        ...RED_DARK,
        label: `${tag} calf`,
      });
      add('box', under, [side * 0.21, 0.64, 0.146], [0.014, 0.2, 0.012], undefined, {
        ...DARK,
        label: `${tag} shin seam`,
      });
      add('cylinder', under, [side * 0.215, 0.3, 0], [0.1, 0.1, 0.1], undefined, {
        ...DARK,
        label: `${tag} ankle`,
      });
      add('box', gold, [side * 0.215, 0.33, 0.1], [0.11, 0.035, 0.05], undefined, {
        ...GOLD,
        label: `${tag} ankle trim`,
      });
      add('box', red, [side * 0.22, 0.16, 0.06], [0.28, 0.16, 0.4], undefined, {
        ...RED,
        label: `${tag} boot`,
      });
      add('wedge', gold, [side * 0.22, 0.1, 0.27], [0.26, 0.12, 0.14], undefined, {
        ...GOLD,
        label: `${tag} toe cap`,
      });
      add('box', redDark, [side * 0.22, 0.09, -0.12], [0.24, 0.1, 0.12], undefined, {
        ...RED_DARK,
        label: `${tag} heel`,
      });
      add('box', under, [side * 0.22, 0.03, 0.06], [0.3, 0.05, 0.44], undefined, {
        ...DARK,
        label: `${tag} sole`,
      });
    }
  });
}

function buildHumanoid(ctx: BuildContext): SceneObject[] {
  const skin = ctx.accent;
  const clothes = ctx.primary;
  return buildParts(ctx, (add) => {
    add('sphere', skin, [0, 2.12, 0], [0.32, 0.36, 0.34], undefined, { ...FINISH_SOFT, label: 'Head' });
    add('sphere', '#3f2a1d', [0, 2.28, -0.03], [0.34, 0.2, 0.36], undefined, { ...FINISH_SOFT, label: 'Hair' });
    add('box', '#1f2937', [-0.12, 2.16, 0.3], [0.07, 0.05, 0.02], undefined, { label: 'Left eye' });
    add('box', '#1f2937', [0.12, 2.16, 0.3], [0.07, 0.05, 0.02], undefined, { label: 'Right eye' });
    add('cylinder', skin, [0, 1.82, 0], [0.13, 0.14, 0.13], undefined, { ...FINISH_SOFT, label: 'Neck' });
    add('capsule', clothes, [0, 1.35, 0], [0.5, 0.62, 0.34], undefined, { ...FINISH_SOFT, label: 'Torso' });
    add('box', '#1f2937', [0, 0.92, 0], [0.7, 0.3, 0.42], undefined, { ...FINISH_SOFT, label: 'Hips' });
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'Left' : 'Right';
      add('cylinder', clothes, [side * 0.45, 1.4, 0], [0.13, 0.46, 0.13], [0, 0, side * 0.1], {
        ...FINISH_SOFT,
        label: `${tag} arm`,
      });
      add('sphere', skin, [side * 0.53, 0.95, 0], [0.14, 0.16, 0.14], undefined, {
        ...FINISH_SOFT,
        label: `${tag} hand`,
      });
      add('cylinder', '#1f2937', [side * 0.18, 0.55, 0], [0.15, 0.42, 0.15], undefined, {
        ...FINISH_SOFT,
        label: `${tag} leg`,
      });
      add('box', '#0f172a', [side * 0.18, 0.1, 0.12], [0.2, 0.14, 0.42], undefined, {
        ...FINISH_SOFT,
        label: `${tag} foot`,
      });
    }
    add('box', '#38bdf8', [0, 1.5, 0.3], [0.3, 0.26, 0.05], undefined, {
      emissive: '#38bdf8',
      emissiveIntensity: 0.7,
      label: 'Badge',
    });
  });
}

function buildQuadruped(ctx: BuildContext): SceneObject[] {
  const fur = ctx.primary;
  const belly = ctx.accent;
  return buildParts(ctx, (add) => {
    add('capsule', fur, [0, 0.95, 0], [0.55, 0.62, 0.5], [Math.PI / 2, 0, 0], { ...FINISH_SOFT, label: 'Body' });
    add('sphere', belly, [0, 0.78, 0.1], [0.4, 0.32, 0.5], undefined, { ...FINISH_SOFT, label: 'Belly' });
    add('sphere', fur, [0, 1.12, 1.05], [0.36, 0.36, 0.36], undefined, { ...FINISH_SOFT, label: 'Head' });
    add('box', belly, [0, 1.02, 1.38], [0.28, 0.22, 0.3], undefined, { ...FINISH_SOFT, label: 'Snout' });
    add('sphere', '#111827', [0, 1.06, 1.54], [0.1, 0.08, 0.06], undefined, { label: 'Nose' });
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'Left' : 'Right';
      add('sphere', '#111827', [side * 0.16, 1.2, 1.33], [0.055, 0.06, 0.04], undefined, {
        emissive: '#fbbf24',
        emissiveIntensity: 1.2,
        label: `${tag} eye`,
      });
      add('cone', fur, [side * 0.19, 1.45, 1.0], [0.13, 0.2, 0.13], undefined, {
        ...FINISH_SOFT,
        label: `${tag} ear`,
      });
      for (const [idx, z] of [0.72, -0.72].entries()) {
        add('cylinder', fur, [side * 0.3, 0.46, z], [0.11, 0.42, 0.11], undefined, {
          ...FINISH_SOFT,
          label: `${tag} ${idx === 0 ? 'front' : 'back'} leg`,
        });
        add('box', '#111827', [side * 0.3, 0.08, z + 0.08], [0.18, 0.12, 0.32], undefined, {
          ...FINISH_SOFT,
          label: `${tag} paw ${idx + 1}`,
        });
      }
    }
    add('cylinder', fur, [0, 1.0, -1.05], [0.09, 0.5, 0.09], [0.9, 0, 0], {
      ...FINISH_SOFT,
      label: 'Tail',
    });
  });
}

function buildDragon(ctx: BuildContext): SceneObject[] {
  const body = ctx.primary;
  const membrane = ctx.accent;
  return buildParts(ctx, (add) => {
    add('capsule', body, [0, 1.1, 0], [0.55, 0.7, 0.5], [Math.PI / 2, 0, 0], { ...FINISH_SOFT, label: 'Body' });
    add('cylinder', body, [0, 1.15, 1.0], [0.3, 0.45, 0.3], [0.5, 0, 0], { ...FINISH_SOFT, label: 'Neck' });
    add('box', body, [0, 1.55, 1.45], [0.5, 0.4, 0.65], undefined, { ...FINISH_SOFT, label: 'Head' });
    add('box', membrane, [0, 1.5, 1.82], [0.36, 0.24, 0.3], undefined, { ...FINISH_SOFT, label: 'Snout' });
    add('sphere', '#facc15', [-0.16, 1.7, 1.72], [0.07, 0.07, 0.04], undefined, {
      emissive: '#facc15',
      emissiveIntensity: 1.8,
      label: 'Left eye',
    });
    add('sphere', '#facc15', [0.16, 1.7, 1.72], [0.07, 0.07, 0.04], undefined, {
      emissive: '#facc15',
      emissiveIntensity: 1.8,
      label: 'Right eye',
    });
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'Left' : 'Right';
      add('cone', '#f8fafc', [side * 0.22, 1.88, 1.3], [0.09, 0.22, 0.09], [0.3, 0, side * 0.2], {
        ...FINISH_SOFT,
        label: `${tag} horn`,
      });
      add('box', membrane, [side * 0.95, 1.5, 0.15], [1.0, 0.04, 0.7], [0, 0, side * 0.35], {
        ...FINISH_SOFT,
        opacity: 0.92,
        label: `${tag} wing`,
      });
      add('box', body, [side * 0.9, 1.35, -0.1], [0.7, 0.06, 0.12], [0, side * 0.3, side * 0.35], {
        ...FINISH_SOFT,
        label: `${tag} wing bone`,
      });
      add('cylinder', body, [side * 0.32, 0.55, 0.7], [0.12, 0.42, 0.12], undefined, {
        ...FINISH_SOFT,
        label: `${tag} front leg`,
      });
      add('cylinder', body, [side * 0.34, 0.55, -0.65], [0.13, 0.42, 0.13], undefined, {
        ...FINISH_SOFT,
        label: `${tag} back leg`,
      });
      add('box', '#111827', [side * 0.32, 0.16, 0.78], [0.2, 0.12, 0.32], undefined, {
        ...FINISH_SOFT,
        label: `${tag} claws`,
      });
    }
    for (let i = 0; i < 4; i++) {
      add('cone', membrane, [0, 1.42 + i * 0.02, 0.5 - i * 0.45], [0.1, 0.16, 0.1], [0, 0, 0], {
        ...FINISH_SOFT,
        label: `Spike ${i + 1}`,
      });
    }
    add('cone', body, [0, 0.95, -1.6], [0.18, 0.7, 0.18], [1.9, 0, 0], {
      ...FINISH_SOFT,
      label: 'Tail',
    });
  });
}

function buildRobot(ctx: BuildContext): SceneObject[] {
  const metal = ctx.primary;
  const joint = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', metal, [0, 1.3, 0], [0.95, 0.9, 0.6], undefined, { ...FINISH_METAL, label: 'Chest' });
    add('sphere', GLOW_BLUE, [0, 1.4, 0.32], [0.16, 0.16, 0.08], undefined, {
      emissive: GLOW_BLUE,
      emissiveIntensity: 2,
      label: 'Core light',
    });
    add('box', metal, [0, 2.02, 0], [0.55, 0.48, 0.5], undefined, { ...FINISH_METAL, label: 'Head' });
    add('box', GLASS_DARK, [0, 2.05, 0.26], [0.42, 0.24, 0.05], undefined, { label: 'Visor' });
    add('box', GLOW_BLUE, [-0.11, 2.06, 0.3], [0.1, 0.05, 0.02], undefined, {
      emissive: GLOW_BLUE,
      emissiveIntensity: 2.4,
      label: 'Left eye',
    });
    add('box', GLOW_BLUE, [0.11, 2.06, 0.3], [0.1, 0.05, 0.02], undefined, {
      emissive: GLOW_BLUE,
      emissiveIntensity: 2.4,
      label: 'Right eye',
    });
    add('cylinder', joint, [0, 2.34, 0], [0.05, 0.18, 0.05], undefined, { ...FINISH_METAL, label: 'Antenna' });
    add('sphere', GLOW_AMBER, [0, 2.5, 0], [0.08, 0.08, 0.08], undefined, {
      emissive: GLOW_AMBER,
      emissiveIntensity: 2,
      label: 'Antenna light',
    });
    add('box', joint, [0, 0.78, 0], [0.7, 0.28, 0.45], undefined, { ...FINISH_METAL, label: 'Hip' });
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'Left' : 'Right';
      add('sphere', joint, [side * 0.62, 1.62, 0], [0.22, 0.22, 0.22], undefined, {
        ...FINISH_METAL,
        label: `${tag} shoulder`,
      });
      add('box', metal, [side * 0.68, 1.25, 0], [0.26, 0.5, 0.28], undefined, {
        ...FINISH_METAL,
        label: `${tag} arm`,
      });
      add('sphere', joint, [side * 0.68, 0.93, 0], [0.16, 0.16, 0.16], undefined, {
        ...FINISH_METAL,
        label: `${tag} elbow`,
      });
      add('box', metal, [side * 0.68, 0.62, 0.02], [0.24, 0.48, 0.26], undefined, {
        ...FINISH_METAL,
        label: `${tag} forearm`,
      });
      add('box', joint, [side * 0.68, 0.3, 0.02], [0.2, 0.2, 0.24], undefined, {
        ...FINISH_METAL,
        label: `${tag} hand`,
      });
      add('box', metal, [side * 0.24, 0.35, 0], [0.3, 0.5, 0.34], undefined, {
        ...FINISH_METAL,
        label: `${tag} leg`,
      });
      add('sphere', joint, [side * 0.24, 0.06, 0], [0.17, 0.17, 0.17], undefined, {
        ...FINISH_METAL,
        label: `${tag} knee`,
      });
      add('box', metal, [side * 0.24, -0.35, 0], [0.28, 0.48, 0.32], undefined, {
        ...FINISH_METAL,
        label: `${tag} shin`,
      });
      add('box', joint, [side * 0.24, -0.64, 0.1], [0.32, 0.16, 0.46], undefined, {
        ...FINISH_METAL,
        label: `${tag} foot`,
      });
    }
  });
}

/* ---------------- vehicles ---------------- */

function buildCar(ctx: BuildContext): SceneObject[] {
  const paint = ctx.primary;
  const trim = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', paint, [0, 0.64, 0], [2.05, 0.46, 3.7], undefined, { ...FINISH_METAL, label: 'Body' });
    add('box', paint, [0, 0.94, -0.18], [1.6, 0.5, 1.8], undefined, { ...FINISH_METAL, label: 'Cabin' });
    add('box', GLASS_DARK, [0, 0.98, 0.74], [1.42, 0.4, 0.07], [-0.35, 0, 0], {
      metalness: 0.4,
      roughness: 0.1,
      opacity: 0.72,
      label: 'Windshield',
    });
    add('box', GLASS_DARK, [0, 0.98, -1.1], [1.42, 0.36, 0.07], [0.32, 0, 0], {
      metalness: 0.4,
      roughness: 0.1,
      opacity: 0.72,
      label: 'Rear window',
    });
    for (const side of [-1, 1] as const) {
      add('box', GLASS_DARK, [side * 0.81, 0.98, -0.18], [0.06, 0.32, 1.35], undefined, {
        metalness: 0.4,
        roughness: 0.1,
        opacity: 0.7,
        label: `${side < 0 ? 'Left' : 'Right'} window`,
      });
    }
    add('box', trim, [0, 0.4, 1.92], [1.55, 0.16, 0.14], undefined, { ...FINISH_METAL, label: 'Front bumper' });
    add('box', trim, [0, 0.4, -1.92], [1.55, 0.16, 0.14], undefined, { ...FINISH_METAL, label: 'Rear bumper' });
    add('sphere', '#fff7cc', [-0.68, 0.66, 1.88], [0.16, 0.1, 0.05], undefined, {
      emissive: '#fff7cc',
      emissiveIntensity: 1.8,
      label: 'Left headlight',
    });
    add('sphere', '#fff7cc', [0.68, 0.66, 1.88], [0.16, 0.1, 0.05], undefined, {
      emissive: '#fff7cc',
      emissiveIntensity: 1.8,
      label: 'Right headlight',
    });
    add('box', '#ef4444', [-0.68, 0.62, -1.9], [0.34, 0.1, 0.04], undefined, {
      emissive: '#ef4444',
      emissiveIntensity: 1.4,
      label: 'Left tail light',
    });
    add('box', '#ef4444', [0.68, 0.62, -1.9], [0.34, 0.1, 0.04], undefined, {
      emissive: '#ef4444',
      emissiveIntensity: 1.4,
      label: 'Right tail light',
    });
    add('box', trim, [0, 1.04, -1.62], [1.2, 0.07, 0.32], undefined, { ...FINISH_METAL, label: 'Spoiler' });
    add('box', trim, [-0.45, 0.93, -1.62], [0.07, 0.16, 0.16], undefined, { ...FINISH_METAL, label: 'Spoiler strut' });
    add('box', trim, [0.45, 0.93, -1.62], [0.07, 0.16, 0.16], undefined, { ...FINISH_METAL, label: 'Spoiler strut' });
    for (const side of [-1, 1] as const) {
      for (const end of [-1, 1] as const) {
        add('cylinder', '#111827', [side * 1.12, 0.34, end * 1.25], [0.54, 0.18, 0.54], [0, 0, Math.PI / 2], {
          metalness: 0.2,
          roughness: 0.85,
          label: `${side < 0 ? 'Left' : 'Right'} ${end < 0 ? 'rear' : 'front'} wheel`,
        });
        add('sphere', '#cbd5e1', [side * 1.16, 0.34, end * 1.25], [0.24, 0.24, 0.24], undefined, {
          ...FINISH_METAL,
          label: 'Rim',
        });
      }
    }
  });
}

function buildMotorcycle(ctx: BuildContext): SceneObject[] {
  const paint = ctx.primary;
  const trim = ctx.accent;
  return buildParts(ctx, (add) => {
    add('cylinder', '#111827', [0, 0.42, 0.78], [0.5, 0.14, 0.5], [0, 0, Math.PI / 2], {
      roughness: 0.85,
      label: 'Front wheel',
    });
    add('cylinder', '#111827', [0, 0.42, -0.78], [0.5, 0.14, 0.5], [0, 0, Math.PI / 2], {
      roughness: 0.85,
      label: 'Rear wheel',
    });
    add('sphere', '#cbd5e1', [0, 0.42, 0.78], [0.2, 0.2, 0.2], undefined, { ...FINISH_METAL, label: 'Front rim' });
    add('sphere', '#cbd5e1', [0, 0.42, -0.78], [0.2, 0.2, 0.2], undefined, { ...FINISH_METAL, label: 'Rear rim' });
    add('box', paint, [0, 0.66, 0], [0.32, 0.3, 1.05], undefined, { ...FINISH_METAL, label: 'Frame' });
    add('box', '#111827', [0, 0.86, -0.28], [0.3, 0.12, 0.55], undefined, { label: 'Seat' });
    add('box', paint, [0, 0.95, 0.55], [0.36, 0.38, 0.3], undefined, { ...FINISH_METAL, label: 'Fairing' });
    add('cylinder', trim, [0, 0.92, 0.78], [0.06, 0.34, 0.06], [0, 0, Math.PI / 2], {
      ...FINISH_METAL,
      label: 'Handlebar',
    });
    add('sphere', '#fff7cc', [0, 0.88, 0.76], [0.1, 0.12, 0.08], undefined, {
      emissive: '#fff7cc',
      emissiveIntensity: 1.8,
      label: 'Headlight',
    });
    add('cylinder', '#94a3b8', [0, 0.55, -0.55], [0.08, 0.6, 0.08], [0, 0, Math.PI / 2], {
      ...FINISH_METAL,
      label: 'Exhaust',
    });
  });
}

function buildTrain(ctx: BuildContext): SceneObject[] {
  const paint = ctx.primary;
  const trim = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', paint, [0, 0.95, 0], [1.1, 0.85, 4.6], undefined, { ...FINISH_METAL, label: 'Locomotive' });
    add('box', trim, [0, 1.55, 0], [0.9, 0.25, 4.2], undefined, { ...FINISH_METAL, label: 'Roof' });
    add('box', GLASS_DARK, [0, 1.2, 2.28], [0.8, 0.42, 0.06], undefined, { label: 'Cab window' });
    add('cylinder', '#111827', [0, 0.35, 1.6], [0.3, 0.12, 0.3], [0, 0, Math.PI / 2], {
      roughness: 0.85,
      label: 'Front axle',
    });
    add('cylinder', '#111827', [0, 0.35, -1.6], [0.3, 0.12, 0.3], [0, 0, Math.PI / 2], {
      roughness: 0.85,
      label: 'Rear axle',
    });
    for (const side of [-1, 1] as const) {
      add('cylinder', '#111827', [side * 0.62, 0.3, 1.6], [0.3, 0.12, 0.3], [0, 0, Math.PI / 2], {
        roughness: 0.85,
        label: 'Wheel',
      });
      add('cylinder', '#111827', [side * 0.62, 0.3, -1.6], [0.3, 0.12, 0.3], [0, 0, Math.PI / 2], {
        roughness: 0.85,
        label: 'Wheel',
      });
    }
    add('cylinder', '#0f172a', [0, 1.72, -1.4], [0.12, 0.5, 0.12], undefined, { label: 'Chimney' });
    add('sphere', GLOW_AMBER, [0, 1.3, 2.3], [0.12, 0.12, 0.08], undefined, {
      emissive: GLOW_AMBER,
      emissiveIntensity: 1.8,
      label: 'Headlight',
    });
  });
}

function buildPlane(ctx: BuildContext): SceneObject[] {
  const paint = ctx.primary;
  const trim = ctx.accent;
  return buildParts(ctx, (add) => {
    add('cylinder', paint, [0, 1.3, 0], [0.32, 1.5, 0.32], [Math.PI / 2, 0, 0], {
      ...FINISH_METAL,
      label: 'Fuselage',
    });
    add('cone', paint, [0, 1.3, 1.75], [0.3, 0.5, 0.3], [Math.PI / 2, 0, 0], {
      ...FINISH_METAL,
      label: 'Nose',
    });
    add('box', paint, [0, 1.3, -0.1], [3.9, 0.08, 0.85], undefined, { ...FINISH_METAL, label: 'Main wing' });
    add('box', trim, [0, 1.5, -1.45], [0.08, 0.62, 0.6], undefined, { ...FINISH_METAL, label: 'Tail fin' });
    add('box', paint, [0, 1.3, -1.5], [1.5, 0.06, 0.4], undefined, { ...FINISH_METAL, label: 'Tail wing' });
    add('box', GLASS_DARK, [0, 1.53, 0.7], [0.36, 0.2, 0.5], undefined, { label: 'Cockpit' });
    for (const side of [-1, 1] as const) {
      add('cylinder', trim, [side * 1.1, 1.16, 0], [0.16, 0.45, 0.16], [Math.PI / 2, 0, 0], {
        ...FINISH_METAL,
        label: 'Engine',
      });
      add('sphere', GLOW_BLUE, [side * 1.1, 1.16, -0.24], [0.11, 0.11, 0.05], undefined, {
        emissive: GLOW_BLUE,
        emissiveIntensity: 1.8,
        label: 'Engine glow',
      });
    }
    add('sphere', '#fff7cc', [0, 1.3, 2.02], [0.08, 0.08, 0.05], undefined, {
      emissive: '#fff7cc',
      emissiveIntensity: 1.6,
      label: 'Landing light',
    });
  });
}

function buildRocket(ctx: BuildContext): SceneObject[] {
  const hull = ctx.primary;
  const trim = ctx.accent;
  return buildParts(ctx, (add) => {
    add('cylinder', hull, [0, 1.45, 0], [0.45, 1.4, 0.45], undefined, { ...FINISH_METAL, label: 'Fuselage' });
    add('cone', trim, [0, 3.0, 0], [0.45, 0.5, 0.45], undefined, { ...FINISH_METAL, label: 'Nose cone' });
    add('sphere', GLASS_DARK, [0, 2.0, 0.3], [0.16, 0.16, 0.08], undefined, { label: 'Window' });
    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * Math.PI * 2;
      add('box', trim, [Math.sin(angle) * 0.55, 0.55, Math.cos(angle) * 0.55], [0.08, 0.7, 0.45], [0, angle, 0], {
        ...FINISH_METAL,
        label: `Fin ${i + 1}`,
      });
    }
    add('cylinder', '#1f2937', [0, 0.3, 0], [0.34, 0.25, 0.34], undefined, { ...FINISH_METAL, label: 'Engine' });
    add('sphere', GLOW_AMBER, [0, 0.1, 0], [0.26, 0.16, 0.26], undefined, {
      emissive: GLOW_AMBER,
      emissiveIntensity: 2.4,
      label: 'Exhaust',
    });
    add('box', '#ef4444', [0, 1.62, 0.46], [0.6, 0.18, 0.04], undefined, {
      emissive: '#ef4444',
      emissiveIntensity: 0.8,
      label: 'Stripe',
    });
    add('box', '#38bdf8', [0, 1.2, 0.46], [0.6, 0.18, 0.04], undefined, {
      emissive: '#38bdf8',
      emissiveIntensity: 0.8,
      label: 'Stripe',
    });
  });
}

function buildShip(ctx: BuildContext): SceneObject[] {
  const hull = ctx.primary;
  const trim = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', hull, [0, 0.5, 0], [1.55, 0.55, 3.6], undefined, { ...FINISH_METAL, label: 'Hull' });
    add('cone', hull, [0, 0.5, 2.25], [1.1, 0.7, 0.55], [Math.PI / 2, 0, 0], {
      ...FINISH_METAL,
      label: 'Bow',
    });
    add('box', trim, [0, 0.95, 0], [1.35, 0.3, 2.6], undefined, { ...FINISH_METAL, label: 'Deck' });
    add('box', '#f8fafc', [0, 1.35, -0.55], [0.85, 0.6, 1.0], undefined, { ...FINISH_SOFT, label: 'Cabin' });
    add('box', GLASS_DARK, [0, 1.4, -0.03], [0.7, 0.25, 0.06], undefined, { label: 'Bridge window' });
    add('cylinder', '#cbd5e1', [0, 2.0, 0.75], [0.06, 0.9, 0.06], undefined, { ...FINISH_METAL, label: 'Mast' });
    add('plane', '#f8fafc', [0, 2.3, 0.35], [0.5, 0.5, 0.5], [0, Math.PI / 2, 0], {
      ...FINISH_SOFT,
      opacity: 0.94,
      label: 'Sail',
    });
    add('box', '#ef4444', [0, 1.72, 0.3], [0.04, 0.4, 0.3], undefined, {
      emissive: '#ef4444',
      emissiveIntensity: 0.6,
      label: 'Flag',
    });
    add('sphere', '#fff7cc', [0, 1.5, 1.2], [0.07, 0.07, 0.07], undefined, {
      emissive: '#fff7cc',
      emissiveIntensity: 1.4,
      label: 'Navigation light',
    });
  });
}

/* ---------------- structures ---------------- */

function buildHouse(ctx: BuildContext): SceneObject[] {
  const wall = ctx.primary;
  const roof = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', wall, [0, 0.9, 0], [2.0, 1.5, 2.0], undefined, { ...FINISH_SOFT, label: 'Walls' });
    add('cone', roof, [0, 2.55, 0], [1.8, 0.85, 1.8], undefined, { ...FINISH_SOFT, label: 'Roof' });
    add('box', '#7c4a21', [0, 0.55, 1.02], [0.42, 1.0, 0.08], undefined, { ...FINISH_SOFT, label: 'Door' });
    add('sphere', '#f5b301', [0.14, 0.55, 1.08], [0.05, 0.05, 0.05], undefined, {
      ...FINISH_METAL,
      label: 'Door handle',
    });
    for (const side of [-1, 1] as const) {
      add('box', GLOW_AMBER, [side * 0.62, 1.12, 1.02], [0.38, 0.38, 0.05], undefined, {
        emissive: GLOW_AMBER,
        emissiveIntensity: 0.9,
        label: `${side < 0 ? 'Left' : 'Right'} window`,
      });
      add('box', wall, [side * 0.62, 1.12, 1.06], [0.06, 0.42, 0.06], undefined, {
        ...FINISH_SOFT,
        label: 'Window frame',
      });
    }
    add('box', '#8b4513', [0.62, 2.4, -0.5], [0.24, 0.8, 0.24], undefined, { ...FINISH_SOFT, label: 'Chimney' });
    add('box', '#4b5563', [0.62, 2.82, -0.5], [0.3, 0.08, 0.3], undefined, { ...FINISH_SOFT, label: 'Chimney cap' });
  });
}

function buildTower(ctx: BuildContext): SceneObject[] {
  const wall = ctx.primary;
  const glass = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', wall, [0, 0.75, 0], [1.7, 1.5, 1.7], undefined, { ...FINISH_METAL, label: 'Base' });
    add('box', glass, [0, 2.1, 0], [1.4, 1.8, 1.4], undefined, {
      metalness: 0.6,
      roughness: 0.15,
      opacity: 0.9,
      label: 'Main tower',
    });
    add('box', wall, [0, 3.35, 0], [1.1, 0.8, 1.1], undefined, { ...FINISH_METAL, label: 'Upper floors' });
    add('box', glass, [0, 4.0, 0], [0.85, 0.5, 0.85], undefined, {
      metalness: 0.6,
      roughness: 0.15,
      opacity: 0.9,
      label: 'Penthouse',
    });
    add('cylinder', '#cbd5e1', [0, 4.6, 0], [0.06, 0.6, 0.06], undefined, { ...FINISH_METAL, label: 'Antenna' });
    add('sphere', '#ef4444', [0, 4.95, 0], [0.08, 0.08, 0.08], undefined, {
      emissive: '#ef4444',
      emissiveIntensity: 2,
      label: 'Beacon',
    });
    for (let i = 0; i < 3; i++) {
      for (const side of [-1, 1] as const) {
        add('box', GLOW_AMBER, [side * 0.71, 1.6 + i * 0.55, 0.4], [0.04, 0.3, 0.5], undefined, {
          emissive: GLOW_AMBER,
          emissiveIntensity: 0.5,
          label: `Window strip ${i + 1}`,
        });
      }
    }
  });
}

function buildCastle(ctx: BuildContext): SceneObject[] {
  const stone = ctx.primary;
  const roof = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', stone, [0, 0.8, 0], [2.2, 1.4, 2.2], undefined, { ...FINISH_SOFT, label: 'Keep' });
    for (const [sx, sz] of [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ] as const) {
      add('cylinder', stone, [sx * 1.0, 1.0, sz * 1.0], [0.32, 1.3, 0.32], undefined, {
        ...FINISH_SOFT,
        label: 'Tower',
      });
      add('cone', roof, [sx * 1.0, 2.0, sz * 1.0], [0.42, 0.7, 0.42], undefined, {
        ...FINISH_SOFT,
        label: 'Tower roof',
      });
    }
    add('box', '#3f2a1d', [0, 0.6, 1.12], [0.5, 0.85, 0.1], undefined, { ...FINISH_SOFT, label: 'Gate' });
    add('box', '#4b5563', [0, 1.62, 1.12], [2.3, 0.18, 0.14], undefined, { ...FINISH_SOFT, label: 'Battlements' });
    for (let i = -2; i <= 2; i++) {
      add('box', stone, [i * 0.45, 1.78, 1.12], [0.24, 0.22, 0.18], undefined, {
        ...FINISH_SOFT,
        label: 'Merlon',
      });
    }
    add('box', GLOW_AMBER, [0, 1.0, 1.13], [0.2, 0.3, 0.04], undefined, {
      emissive: GLOW_AMBER,
      emissiveIntensity: 0.9,
      label: 'Gate light',
    });
  });
}

/* ---------------- nature ---------------- */

function buildTree(ctx: BuildContext): SceneObject[] {
  const trunk = '#7c4a21';
  const leaves = ctx.primary;
  const pine = /\b(pine|fir|spruce|christmas)\b/i.test(ctx.subject);
  return buildParts(ctx, (add) => {
    add('cylinder', trunk, [0, 0.9, 0], [0.22, 1.3, 0.22], undefined, { ...FINISH_SOFT, label: 'Trunk' });
    if (pine) {
      for (let i = 0; i < 4; i++) {
        add('cone', leaves, [0, 1.65 + i * 0.55, 0], [0.85 - i * 0.15, 0.7, 0.85 - i * 0.15], undefined, {
          ...FINISH_SOFT,
          label: `Foliage ${i + 1}`,
        });
      }
    } else {
      add('sphere', leaves, [0, 2.0, 0], [1.0, 0.85, 1.0], undefined, { ...FINISH_SOFT, label: 'Canopy' });
      add('sphere', leaves, [0.45, 2.4, -0.2], [0.62, 0.55, 0.62], undefined, {
        ...FINISH_SOFT,
        label: 'Canopy 2',
      });
      add('sphere', leaves, [-0.48, 2.25, 0.22], [0.55, 0.5, 0.55], undefined, {
        ...FINISH_SOFT,
        label: 'Canopy 3',
      });
      add('sphere', leaves, [0.05, 2.75, 0.1], [0.5, 0.45, 0.5], undefined, {
        ...FINISH_SOFT,
        label: 'Canopy 4',
      });
    }
    add('cylinder', trunk, [0.2, 1.6, 0], [0.08, 0.5, 0.08], [0, 0, -0.5], {
      ...FINISH_SOFT,
      label: 'Branch',
    });
  });
}

function buildFlower(ctx: BuildContext): SceneObject[] {
  const stem = '#16a34a';
  const petals = ctx.primary;
  const center = ctx.accent;
  const cactus = /\bcactus\b/i.test(ctx.subject);
  return buildParts(ctx, (add) => {
    if (cactus) {
      add('capsule', stem, [0, 1.0, 0], [0.35, 0.8, 0.35], undefined, { ...FINISH_SOFT, label: 'Stem' });
      add('capsule', stem, [0.4, 1.25, 0], [0.18, 0.4, 0.18], [0, 0, -0.5], {
        ...FINISH_SOFT,
        label: 'Arm',
      });
      add('cone', petals, [0, 1.9, 0], [0.12, 0.18, 0.12], undefined, { ...FINISH_SOFT, label: 'Flower' });
      return;
    }
    add('cylinder', stem, [0, 0.75, 0], [0.07, 0.75, 0.07], undefined, { ...FINISH_SOFT, label: 'Stem' });
    add('sphere', '#22c55e', [-0.2, 0.85, 0], [0.2, 0.08, 0.12], [0, 0, 0.3], {
      ...FINISH_SOFT,
      label: 'Leaf',
    });
    add('sphere', '#22c55e', [0.2, 0.5, 0], [0.2, 0.08, 0.12], [0, 0, -0.3], {
      ...FINISH_SOFT,
      label: 'Leaf 2',
    });
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * Math.PI * 2;
      add('sphere', petals, [Math.cos(angle) * 0.3, 1.55 + Math.sin(angle) * 0.2, Math.sin(angle) * 0.3], [0.26, 0.12, 0.18], [0, angle, 0], {
        ...FINISH_SOFT,
        label: `Petal ${i + 1}`,
      });
    }
    add('sphere', center, [0, 1.55, 0], [0.16, 0.16, 0.16], undefined, {
      emissive: center,
      emissiveIntensity: 0.5,
      label: 'Pollen',
    });
  });
}

/* ---------------- devices ---------------- */

function buildPhone(ctx: BuildContext): SceneObject[] {
  const body = ctx.primary;
  const screen = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', body, [0, 1.05, 0], [0.9, 1.85, 0.16], undefined, { ...FINISH_METAL, label: 'Body' });
    add('box', screen, [0, 1.08, 0.1], [0.78, 1.6, 0.03], undefined, {
      emissive: screen,
      emissiveIntensity: 0.7,
      metalness: 0.2,
      roughness: 0.1,
      label: 'Screen',
    });
    add('box', '#111827', [0, 1.82, 0.12], [0.24, 0.08, 0.02], undefined, { label: 'Speaker' });
    add('box', '#111827', [0, 0.3, 0.12], [0.18, 0.05, 0.02], undefined, { label: 'Home button' });
    add('box', body, [0.36, 1.5, 0.09], [0.04, 0.2, 0.03], undefined, { ...FINISH_METAL, label: 'Volume button' });
    add('box', '#0f172a', [0.22, 1.75, -0.1], [0.32, 0.32, 0.05], undefined, { label: 'Camera module' });
    add('sphere', GLASS_DARK, [0.16, 1.8, -0.13], [0.09, 0.09, 0.04], undefined, { label: 'Lens 1' });
    add('sphere', GLASS_DARK, [0.3, 1.7, -0.13], [0.08, 0.08, 0.04], undefined, { label: 'Lens 2' });
  });
}

function buildLaptop(ctx: BuildContext): SceneObject[] {
  const shell = ctx.primary;
  const screen = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', shell, [0, 0.12, 0], [1.4, 0.09, 0.95], undefined, { ...FINISH_METAL, label: 'Base' });
    add('box', '#1f2937', [0, 0.18, 0.04], [1.18, 0.03, 0.62], undefined, { label: 'Keyboard' });
    add('box', shell, [0, 0.55, -0.42], [1.4, 0.9, 0.06], [-0.22, 0, 0], { ...FINISH_METAL, label: 'Lid' });
    add('box', screen, [0, 0.52, -0.38], [1.24, 0.76, 0.02], [-0.22, 0, 0], {
      emissive: screen,
      emissiveIntensity: 0.55,
      metalness: 0.15,
      roughness: 0.12,
      label: 'Display',
    });
    add('sphere', '#cbd5e1', [0, 0.13, 0.35], [0.12, 0.03, 0.08], undefined, { label: 'Trackpad' });
  });
}

function buildMonitor(ctx: BuildContext): SceneObject[] {
  const shell = ctx.primary;
  const screen = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', shell, [0, 1.3, 0], [1.8, 1.05, 0.1], undefined, { ...FINISH_METAL, label: 'Bezel' });
    add('box', screen, [0, 1.3, 0.06], [1.66, 0.92, 0.02], undefined, {
      emissive: screen,
      emissiveIntensity: 0.7,
      metalness: 0.1,
      roughness: 0.1,
      label: 'Screen',
    });
    add('cylinder', '#94a3b8', [0, 0.6, -0.08], [0.08, 0.3, 0.08], undefined, { ...FINISH_METAL, label: 'Neck' });
    add('box', '#94a3b8', [0, 0.32, -0.1], [0.7, 0.06, 0.45], undefined, { ...FINISH_METAL, label: 'Stand' });
    add('sphere', '#38d3ff', [0.72, 1.3, 0.08], [0.04, 0.04, 0.02], undefined, {
      emissive: '#38d3ff',
      emissiveIntensity: 2,
      label: 'Power light',
    });
  });
}

function buildCamera(ctx: BuildContext): SceneObject[] {
  const body = ctx.primary;
  const lens = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', body, [0, 0.75, 0], [0.95, 0.55, 0.42], undefined, { ...FINISH_METAL, label: 'Body' });
    add('cylinder', lens, [0, 0.75, 0.45], [0.3, 0.3, 0.3], [Math.PI / 2, 0, 0], {
      ...FINISH_METAL,
      label: 'Lens barrel',
    });
    add('cylinder', GLASS_DARK, [0, 0.75, 0.68], [0.22, 0.05, 0.22], [Math.PI / 2, 0, 0], {
      metalness: 0.4,
      roughness: 0.05,
      label: 'Glass',
    });
    add('box', body, [0, 1.1, 0], [0.35, 0.2, 0.3], undefined, { ...FINISH_METAL, label: 'Viewfinder' });
    add('sphere', '#f8fafc', [0.35, 1.08, 0.05], [0.07, 0.07, 0.04], undefined, {
      emissive: '#f8fafc',
      emissiveIntensity: 0.8,
      label: 'Flash',
    });
    add('cylinder', '#94a3b8', [0.3, 1.15, -0.05], [0.05, 0.04, 0.05], undefined, {
      ...FINISH_METAL,
      label: 'Shutter',
    });
  });
}

function buildWatch(ctx: BuildContext): SceneObject[] {
  const body = ctx.primary;
  const face = ctx.accent;
  return buildParts(ctx, (add) => {
    add('cylinder', body, [0, 1.2, 0], [0.55, 0.12, 0.55], [Math.PI / 2, 0, 0], {
      ...FINISH_METAL,
      label: 'Case',
    });
    add('cylinder', face, [0, 1.2, 0.09], [0.44, 0.02, 0.44], [Math.PI / 2, 0, 0], {
      emissive: face,
      emissiveIntensity: 0.9,
      metalness: 0.1,
      roughness: 0.1,
      label: 'Dial',
    });
    add('box', '#38d3ff', [0, 1.2, 0.12], [0.03, 0.24, 0.02], undefined, {
      emissive: '#38d3ff',
      emissiveIntensity: 1.2,
      label: 'Hour hand',
    });
    add('box', '#38d3ff', [0.1, 1.2, 0.12], [0.18, 0.03, 0.02], undefined, {
      emissive: '#38d3ff',
      emissiveIntensity: 1.2,
      label: 'Minute hand',
    });
    add('box', '#0f172a', [0, 1.72, 0], [0.18, 0.42, 0.08], undefined, { label: 'Upper strap' });
    add('box', '#0f172a', [0, 0.68, 0], [0.18, 0.42, 0.08], undefined, { label: 'Lower strap' });
  });
}

/* ---------------- objects ---------------- */

function buildChair(ctx: BuildContext): SceneObject[] {
  const fabric = ctx.primary;
  const frame = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', fabric, [0, 0.62, 0], [0.8, 0.14, 0.8], undefined, { ...FINISH_SOFT, label: 'Seat' });
    add('box', fabric, [0, 1.18, -0.35], [0.8, 0.9, 0.12], [-0.12, 0, 0], { ...FINISH_SOFT, label: 'Back' });
    for (const [sx, sz] of [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ] as const) {
      add('cylinder', frame, [sx * 0.32, 0.3, sz * 0.32], [0.05, 0.32, 0.05], undefined, {
        ...FINISH_METAL,
        label: 'Leg',
      });
    }
    add('box', frame, [-0.42, 0.86, 0], [0.08, 0.08, 0.72], undefined, { ...FINISH_METAL, label: 'Armrest' });
    add('box', frame, [0.42, 0.86, 0], [0.08, 0.08, 0.72], undefined, { ...FINISH_METAL, label: 'Armrest' });
  });
}

function buildTable(ctx: BuildContext): SceneObject[] {
  const top = ctx.primary;
  const legs = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', top, [0, 1.0, 0], [1.8, 0.1, 1.1], undefined, { ...FINISH_METAL, label: 'Table top' });
    for (const [sx, sz] of [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ] as const) {
      add('cylinder', legs, [sx * 0.72, 0.5, sz * 0.42], [0.07, 0.5, 0.07], undefined, {
        ...FINISH_METAL,
        label: 'Leg',
      });
    }
    add('box', legs, [0, 0.72, 0], [1.5, 0.06, 0.9], undefined, { ...FINISH_METAL, label: 'Frame' });
  });
}

function buildLamp(ctx: BuildContext): SceneObject[] {
  const base = ctx.accent;
  const shade = ctx.primary;
  return buildParts(ctx, (add) => {
    add('cylinder', base, [0, 0.08, 0], [0.35, 0.06, 0.35], undefined, { ...FINISH_METAL, label: 'Base' });
    add('cylinder', base, [0, 0.8, 0], [0.05, 0.75, 0.05], undefined, { ...FINISH_METAL, label: 'Pole' });
    add('cone', shade, [0, 1.72, 0], [0.55, 0.45, 0.55], undefined, {
      ...FINISH_SOFT,
      opacity: 0.92,
      label: 'Shade',
    });
    add('sphere', GLOW_AMBER, [0, 1.5, 0], [0.22, 0.22, 0.22], undefined, {
      emissive: GLOW_AMBER,
      emissiveIntensity: 2,
      label: 'Bulb',
    });
  });
}

function buildCup(ctx: BuildContext): SceneObject[] {
  const body = ctx.primary;
  return buildParts(ctx, (add) => {
    add('cylinder', body, [0, 0.6, 0], [0.42, 0.45, 0.42], undefined, { ...FINISH_SOFT, label: 'Cup' });
    add('cylinder', '#3b2416', [0, 0.78, 0], [0.36, 0.03, 0.36], undefined, {
      roughness: 0.2,
      label: 'Coffee',
    });
    add('torus', body, [0.46, 0.62, 0], [0.3, 0.3, 0.3], [0, Math.PI / 2, 0], {
      ...FINISH_SOFT,
      label: 'Handle',
    });
    add('sphere', '#f8fafc', [0.1, 0.8, 0.05], [0.1, 0.02, 0.1], undefined, { label: 'Steam' });
  });
}

function buildBottle(ctx: BuildContext): SceneObject[] {
  const glass = ctx.primary;
  return buildParts(ctx, (add) => {
    add('cylinder', glass, [0, 0.7, 0], [0.34, 0.6, 0.34], undefined, {
      metalness: 0.3,
      roughness: 0.15,
      opacity: 0.85,
      label: 'Body',
    });
    add('cylinder', glass, [0, 1.35, 0], [0.16, 0.3, 0.16], undefined, {
      metalness: 0.3,
      roughness: 0.15,
      opacity: 0.85,
      label: 'Neck',
    });
    add('cylinder', ctx.accent, [0, 1.56, 0], [0.18, 0.12, 0.18], undefined, {
      ...FINISH_METAL,
      label: 'Cap',
    });
    add('box', '#f8fafc', [0, 0.72, 0.33], [0.32, 0.3, 0.02], undefined, { label: 'Label' });
  });
}

function buildSword(ctx: BuildContext): SceneObject[] {
  const blade = '#dbeafe';
  const guard = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', blade, [0, 1.6, 0], [0.11, 1.2, 0.03], undefined, { ...FINISH_METAL, label: 'Blade' });
    add('cone', blade, [0, 2.55, 0], [0.08, 0.22, 0.03], undefined, { ...FINISH_METAL, label: 'Tip' });
    add('box', guard, [0, 0.72, 0], [0.62, 0.08, 0.12], undefined, { ...FINISH_METAL, label: 'Guard' });
    add('cylinder', '#7c4a21', [0, 0.4, 0], [0.07, 0.32, 0.07], undefined, { ...FINISH_SOFT, label: 'Grip' });
    add('sphere', guard, [0, 0.18, 0], [0.11, 0.11, 0.11], undefined, { ...FINISH_METAL, label: 'Pommel' });
  });
}

function buildShield(ctx: BuildContext): SceneObject[] {
  const field = ctx.primary;
  const star = ctx.accent;
  return buildParts(ctx, (add) => {
    add('cylinder', field, [0, 1.1, 0], [1.0, 0.08, 1.0], [Math.PI / 2, 0, 0], {
      ...FINISH_METAL,
      label: 'Shield',
    });
    add('torus', star, [0, 1.1, 0.02], [0.95, 0.95, 0.95], undefined, {
      ...FINISH_METAL,
      label: 'Rim',
    });
    add('octahedron', star, [0, 1.1, 0.15], [0.42, 0.42, 0.08], undefined, {
      ...FINISH_METAL,
      emissive: star,
      emissiveIntensity: 0.4,
      label: 'Star',
    });
  });
}

function buildGun(ctx: BuildContext): SceneObject[] {
  const metal = ctx.primary;
  const grip = ctx.accent;
  return buildParts(ctx, (add) => {
    add('box', metal, [0, 1.05, 0.15], [0.22, 0.18, 0.9], undefined, { ...FINISH_METAL, label: 'Slide' });
    add('cylinder', metal, [0, 1.05, 0.68], [0.08, 0.32, 0.08], [Math.PI / 2, 0, 0], {
      ...FINISH_METAL,
      label: 'Barrel',
    });
    add('box', grip, [0, 0.78, -0.15], [0.2, 0.45, 0.26], [0.3, 0, 0], { ...FINISH_SOFT, label: 'Grip' });
    add('torus', '#111827', [0, 0.92, 0.2], [0.12, 0.12, 0.12], [0, Math.PI / 2, 0], {
      ...FINISH_METAL,
      label: 'Trigger guard',
    });
    add('box', metal, [0, 1.18, -0.05], [0.16, 0.05, 0.3], undefined, { ...FINISH_METAL, label: 'Sight' });
  });
}

/* ---------------- cosmic ---------------- */

function buildPlanet(ctx: BuildContext): SceneObject[] {
  const world = ctx.primary;
  const accent = ctx.accent;
  const earth = /\b(earth|world|globe)\b/i.test(ctx.subject);
  const saturn = /\b(saturn)\b/i.test(ctx.subject);
  return buildParts(ctx, (add) => {
    add('sphere', world, [0, 1.3, 0], [1.25, 1.25, 1.25], undefined, {
      metalness: 0.1,
      roughness: 0.85,
      label: 'Planet',
    });
    if (earth) {
      add('sphere', '#22c55e', [0.45, 1.65, 0.85], [0.42, 0.32, 0.18], undefined, {
        ...FINISH_SOFT,
        label: 'Continent',
      });
      add('sphere', '#22c55e', [-0.5, 0.95, 0.85], [0.35, 0.28, 0.16], undefined, {
        ...FINISH_SOFT,
        label: 'Continent 2',
      });
      add('sphere', '#f8fafc', [-0.2, 2.2, 0.1], [0.5, 0.24, 0.5], undefined, {
        ...FINISH_SOFT,
        label: 'Polar cap',
      });
    }
    if (saturn) {
      add('torus', accent, [0, 1.3, 0], [2.3, 2.3, 2.3], [Math.PI / 2.4, 0, 0.2], {
        ...FINISH_SOFT,
        opacity: 0.85,
        label: 'Ring system',
      });
    }
    add('sphere', '#e2e8f0', [2.0, 2.3, -0.5], [0.24, 0.24, 0.24], undefined, {
      ...FINISH_SOFT,
      label: 'Moon',
    });
    add('sphere', accent, [-2.1, 0.5, 0.6], [0.12, 0.12, 0.12], undefined, {
      emissive: accent,
      emissiveIntensity: 1.2,
      label: 'Satellite',
    });
  });
}

function buildAtom(ctx: BuildContext): SceneObject[] {
  const nucleus = ctx.primary;
  const orbitColour = ctx.accent;
  return buildParts(ctx, (add) => {
    add('sphere', nucleus, [0, 1.3, 0], [0.38, 0.38, 0.38], undefined, {
      emissive: nucleus,
      emissiveIntensity: 1.4,
      label: 'Nucleus',
    });
    const orbits: Array<{ rotation: Vec3; electron: Vec3 }> = [
      { rotation: [0, 0, 0], electron: [1.0, 0, 0] },
      { rotation: [Math.PI / 2, 0, 0], electron: [0, 1.0, 0] },
      { rotation: [0, 0, Math.PI / 2], electron: [0, 0, 1.0] },
    ];
    orbits.forEach((orbit, index) => {
      add('torus', orbitColour, [0, 1.3, 0], [1.0, 1.0, 1.0], orbit.rotation, {
        ...FINISH_SOFT,
        opacity: 0.8,
        label: `Orbit ${index + 1}`,
      });
      add(
        'sphere',
        '#f8fafc',
        [orbit.electron[0], 1.3 + orbit.electron[1], orbit.electron[2]],
        [0.11, 0.11, 0.11],
        undefined,
        { emissive: '#f8fafc', emissiveIntensity: 1.4, label: `Electron ${index + 1}` },
      );
    });
  });
}

function buildHeart(ctx: BuildContext): SceneObject[] {
  const red = ctx.primary;
  return buildParts(ctx, (add) => {
    add('sphere', red, [-0.28, 1.5, 0], [0.5, 0.5, 0.45], undefined, { ...FINISH_SOFT, label: 'Left lobe' });
    add('sphere', red, [0.28, 1.5, 0], [0.5, 0.5, 0.45], undefined, { ...FINISH_SOFT, label: 'Right lobe' });
    add('cone', red, [0, 0.95, 0], [0.75, 0.6, 0.5], [0, 0, Math.PI], { ...FINISH_SOFT, label: 'Point' });
    add('sphere', '#fca5a5', [0.12, 1.7, 0.32], [0.14, 0.08, 0.08], undefined, {
      emissive: '#fca5a5',
      emissiveIntensity: 0.6,
      label: 'Highlight',
    });
  });
}

function buildGem(ctx: BuildContext): SceneObject[] {
  const gem = ctx.primary;
  const accent = ctx.accent;
  return buildParts(ctx, (add) => {
    add('octahedron', gem, [0, 1.3, 0], [0.7, 0.95, 0.7], [0, 0.4, 0], {
      metalness: 0.35,
      roughness: 0.08,
      opacity: 0.92,
      label: 'Gem',
    });
    add('octahedron', accent, [0, 1.3, 0], [0.34, 0.5, 0.34], [0, 0.4, 0], {
      emissive: accent,
      emissiveIntensity: 1.4,
      label: 'Core',
    });
    add('torus', accent, [0, 0.45, 0], [0.85, 0.85, 0.85], [Math.PI / 2, 0, 0], {
      ...FINISH_METAL,
      label: 'Base ring',
    });
    add('cylinder', '#1f2937', [0, 0.2, 0], [0.45, 0.15, 0.45], undefined, {
      ...FINISH_METAL,
      label: 'Pedestal',
    });
  });
}

function buildAbstract(ctx: BuildContext): SceneObject[] {
  const primary = ctx.primary;
  const accent = ctx.accent;
  return buildParts(ctx, (add) => {
    add('cylinder', '#1f2937', [0, 0.15, 0], [0.55, 0.18, 0.55], undefined, {
      ...FINISH_METAL,
      label: 'Pedestal',
    });
    add('torus', accent, [0, 0.35, 0], [0.8, 0.8, 0.8], [Math.PI / 2, 0, 0], {
      ...FINISH_METAL,
      emissive: accent,
      emissiveIntensity: 0.8,
      label: 'Base ring',
    });
    add('icosahedron', primary, [0, 1.45, 0], [0.75, 0.75, 0.75], [0, 0, 0], {
      ...FINISH_METAL,
      emissive: primary,
      emissiveIntensity: 0.35,
      label: 'Core',
    });
    add('torus', accent, [0, 1.45, 0], [1.15, 1.15, 1.15], [Math.PI / 2.6, 0, 0.3], {
      ...FINISH_METAL,
      emissive: accent,
      emissiveIntensity: 0.6,
      label: 'Ring',
    });
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2;
      add('sphere', accent, [Math.cos(angle) * 1.35, 1.45 + Math.sin(angle * 2) * 0.45, Math.sin(angle) * 1.35], [0.12, 0.12, 0.12], undefined, {
        emissive: accent,
        emissiveIntensity: 1.6,
        label: `Node ${i + 1}`,
      });
    }
    add('cylinder', primary, [0, 0.72, 0], [0.09, 0.28, 0.09], undefined, {
      ...FINISH_METAL,
      label: 'Pylon',
    });
  });
}

/* ---------------- catalogue ---------------- */

interface ModelEntry {
  label: string;
  keywords: string[];
  defaultColor: string;
  accent?: string;
  build: (ctx: BuildContext) => SceneObject[];
}

const MODEL_CATALOG: ModelEntry[] = [
  {
    label: 'armoured suit',
    keywords: ['iron man suit', 'iron man', 'ironman', 'iron-man', 'war machine', 'armor suit', 'armour suit', 'armored suit', 'armoured suit', 'suit of armor', 'suit of armour', 'mark 42', 'mark 3', 'mark 85', 'avenger', 'suit'],
    defaultColor: '#9e1218',
    accent: '#d9a441',
    build: buildArmoredSuit,
  },
  {
    label: 'robot',
    keywords: ['robot', 'mech', 'mecha', 'droid', 'android', 'cyborg', 'terminator', 'automaton'],
    defaultColor: '#94a3b8',
    accent: '#38d3ff',
    build: buildRobot,
  },
  {
    label: 'dragon',
    keywords: ['dragon', 'wyvern', 'drake', 'serpent', 'flying lizard'],
    defaultColor: '#15803d',
    accent: '#f5b301',
    build: buildDragon,
  },
  {
    label: 'humanoid',
    keywords: ['human', 'humanoid', 'man', 'woman', 'person', 'people', 'character', 'hero', 'villain', 'soldier', 'warrior', 'knight', 'astronaut', 'wizard', 'king', 'queen', 'prince', 'princess', 'girl', 'boy', 'baby', 'figure', 'statue', 'avatar'],
    defaultColor: '#3b82f6',
    accent: '#e0ac69',
    build: buildHumanoid,
  },
  {
    label: 'creature',
    keywords: ['dog', 'cat', 'horse', 'lion', 'tiger', 'wolf', 'bear', 'cow', 'pig', 'sheep', 'rabbit', 'bunny', 'fox', 'deer', 'elephant', 'animal', 'pet', 'dinosaur', 'puppy', 'kitten', 'goat', 'monkey', 'mouse', 'rat', 'giraffe', 'zebra', 'panda'],
    defaultColor: '#a16207',
    accent: '#f5deb3',
    build: buildQuadruped,
  },
  {
    label: 'race car',
    keywords: ['race car', 'racecar', 'racing', 'formula', 'f1'],
    defaultColor: '#dc2626',
    accent: '#111827',
    build: buildCar,
  },
  {
    label: 'car',
    keywords: ['car', 'automobile', 'sedan', 'suv', 'truck', 'van', 'bus', 'taxi', 'jeep', 'vehicle', 'limousine', 'pickup'],
    defaultColor: '#dc2626',
    accent: '#111827',
    build: buildCar,
  },
  {
    label: 'motorcycle',
    keywords: ['motorcycle', 'motorbike', 'bike', 'bicycle', 'scooter'],
    defaultColor: '#0ea5e9',
    accent: '#94a3b8',
    build: buildMotorcycle,
  },
  {
    label: 'train',
    keywords: ['train', 'locomotive', 'tram', 'railway'],
    defaultColor: '#b91c1c',
    accent: '#f5b301',
    build: buildTrain,
  },
  {
    label: 'airplane',
    keywords: ['airplane', 'aeroplane', 'plane', 'jet', 'aircraft', 'fighter', 'bomber', 'airliner'],
    defaultColor: '#e5e7eb',
    accent: '#ef4444',
    build: buildPlane,
  },
  {
    label: 'rocket',
    keywords: ['rocket', 'spaceship', 'space ship', 'spacecraft', 'shuttle', 'ufo', 'flying saucer', 'satellite', 'missile', 'starship'],
    defaultColor: '#e5e7eb',
    accent: '#ef4444',
    build: buildRocket,
  },
  {
    label: 'ship',
    keywords: ['ship', 'boat', 'yacht', 'vessel', 'sailboat', 'submarine', 'cruise', 'galleon'],
    defaultColor: '#f8fafc',
    accent: '#0ea5e9',
    build: buildShip,
  },
  {
    label: 'house',
    keywords: ['house', 'home', 'cottage', 'cabin', 'villa', 'residence', 'bungalow'],
    defaultColor: '#e2e8f0',
    accent: '#7c3aed',
    build: buildHouse,
  },
  {
    label: 'tower',
    keywords: ['tower', 'skyscraper', 'building', 'office', 'hotel', 'apartment'],
    defaultColor: '#94a3b8',
    accent: '#38bdf8',
    build: buildTower,
  },
  {
    label: 'castle',
    keywords: ['castle', 'fortress', 'palace', 'temple', 'church', 'cathedral', 'fort'],
    defaultColor: '#cbd5e1',
    accent: '#b91c1c',
    build: buildCastle,
  },
  {
    label: 'tree',
    keywords: ['tree', 'oak', 'pine', 'fir', 'spruce', 'palm', 'forest', 'bush', 'wood'],
    defaultColor: '#22c55e',
    accent: '#7c4a21',
    build: buildTree,
  },
  {
    label: 'flower',
    keywords: ['flower', 'rose', 'sunflower', 'tulip', 'daisy', 'plant', 'cactus', 'lotus'],
    defaultColor: '#ec4899',
    accent: '#facc15',
    build: buildFlower,
  },
  {
    label: 'smartphone',
    keywords: ['smartphone', 'android phone', 'phone', 'iphone', 'mobile', 'cellphone', 'cell phone'],
    defaultColor: '#111827',
    accent: '#38bdf8',
    build: buildPhone,
  },
  {
    label: 'laptop',
    keywords: ['laptop', 'notebook', 'macbook', 'computer', 'pc', 'workstation'],
    defaultColor: '#94a3b8',
    accent: '#38bdf8',
    build: buildLaptop,
  },
  {
    label: 'monitor',
    keywords: ['computer monitor', 'monitor', 'screen', 'tv', 'television', 'display'],
    defaultColor: '#1f2937',
    accent: '#38bdf8',
    build: buildMonitor,
  },
  {
    label: 'camera',
    keywords: ['camera', 'dslr', 'lens', 'photography'],
    defaultColor: '#111827',
    accent: '#94a3b8',
    build: buildCamera,
  },
  {
    label: 'watch',
    keywords: ['watch', 'clock', 'smartwatch', 'timepiece'],
    defaultColor: '#94a3b8',
    accent: '#0f172a',
    build: buildWatch,
  },
  {
    label: 'chair',
    keywords: ['chair', 'stool', 'armchair'],
    defaultColor: '#0ea5e9',
    accent: '#334155',
    build: buildChair,
  },
  {
    label: 'table',
    keywords: ['table', 'desk', 'workbench'],
    defaultColor: '#92400e',
    accent: '#334155',
    build: buildTable,
  },
  {
    label: 'lamp',
    keywords: ['lamp', 'lantern', 'light fixture', 'desk light'],
    defaultColor: '#f5b301',
    accent: '#334155',
    build: buildLamp,
  },
  {
    label: 'cup',
    keywords: ['cup', 'mug', 'coffee', 'tea', 'espresso'],
    defaultColor: '#f8fafc',
    accent: '#7c4a21',
    build: buildCup,
  },
  {
    label: 'bottle',
    keywords: ['bottle', 'flask', 'vase', 'jar'],
    defaultColor: '#38bdf8',
    accent: '#f5b301',
    build: buildBottle,
  },
  {
    label: 'sword',
    keywords: ['sword', 'blade', 'katana', 'dagger', 'knife', 'excalibur'],
    defaultColor: '#dbeafe',
    accent: '#f5b301',
    build: buildSword,
  },
  {
    label: 'shield',
    keywords: ['shield', 'buckler', 'aegis'],
    defaultColor: '#1d4ed8',
    accent: '#f8fafc',
    build: buildShield,
  },
  {
    label: 'gun',
    keywords: ['gun', 'pistol', 'rifle', 'revolver', 'blaster', 'firearm'],
    defaultColor: '#334155',
    accent: '#7c4a21',
    build: buildGun,
  },
  {
    label: 'planet',
    keywords: ['planet', 'earth', 'globe', 'world', 'moon', 'sun', 'star', 'galaxy', 'solar system', 'mars', 'jupiter', 'saturn', 'venus', 'neptune', 'pluto'],
    defaultColor: '#3b82f6',
    accent: '#f5b301',
    build: buildPlanet,
  },
  {
    label: 'atom',
    keywords: ['atom', 'molecule', 'dna', 'nucleus', 'particle', 'physics'],
    defaultColor: '#38d3ff',
    accent: '#a78bfa',
    build: buildAtom,
  },
  {
    label: 'heart',
    keywords: ['heart', 'love'],
    defaultColor: '#ef4444',
    accent: '#fca5a5',
    build: buildHeart,
  },
  {
    label: 'gem',
    keywords: ['diamond', 'gem', 'jewel', 'crystal', 'ruby', 'emerald', 'sapphire', 'gemstone'],
    defaultColor: '#38bdf8',
    accent: '#f8fafc',
    build: buildGem,
  },
];

/* ---------------- colour helpers ---------------- */

const NAMED_COLORS: Record<string, string> = {
  red: '#ef4444',
  crimson: '#dc2626',
  maroon: '#7f1d1d',
  scarlet: '#dc2626',
  blue: '#3b82f6',
  navy: '#1e3a8a',
  navyblue: '#1e3a8a',
  azure: '#0ea5e9',
  sky: '#38bdf8',
  cyan: '#22d3ee',
  teal: '#14b8a6',
  turquoise: '#2dd4bf',
  green: '#22c55e',
  lime: '#a3e635',
  emerald: '#10b981',
  olive: '#65a30d',
  yellow: '#facc15',
  gold: '#f5b301',
  amber: '#f59e0b',
  orange: '#fb923c',
  purple: '#a855f7',
  violet: '#8b5cf6',
  indigo: '#6366f1',
  magenta: '#e879f9',
  pink: '#ec4899',
  white: '#f8fafc',
  silver: '#cbd5e1',
  grey: '#94a3b8',
  gray: '#94a3b8',
  black: '#111827',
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

function colorHex(word: string | null, fallback = '#38d3ff'): string {
  if (!word) return fallback;
  const text = word.trim().toLowerCase();
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text;
  return NAMED_COLORS[text.replace(/[\s_-]+/g, '')] ?? NAMED_COLORS[text] ?? fallback;
}

function shadeHex(hex: string, amount: number): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return hex;
  const value = parseInt(match[1], 16);
  const mix = (channel: number): number =>
    Math.max(0, Math.min(255, Math.round(channel + (amount >= 0 ? (255 - channel) * amount : channel * amount))));
  const r = mix((value >> 16) & 255);
  const g = mix((value >> 8) & 255);
  const b = mix(value & 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

/** Release GPU memory for an imported GLB/glTF hierarchy. */
function disposeObject3D(root: THREE.Object3D): void {
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    mesh.geometry?.dispose();
    const list = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of list) {
      materials.add(material);
      for (const value of Object.values(material as unknown as Record<string, unknown>)) {
        if (value && (value as THREE.Texture).isTexture) textures.add(value as THREE.Texture);
      }
    }
  });
  for (const material of materials) material.dispose();
  for (const texture of textures) texture.dispose();
}

function hasWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text);
}

function titleCase(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => (word.length ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(' ');
}

function extractSubject(text: string): string {
  let value = text.toLowerCase().replace(/\s+/g, ' ').trim();
  value = value.replace(/^(please|okay|ok|jarvis|hey jarvis)[,\s]+/g, '');
  const afterOf = value.match(/\b(?:of|for)\s+(.+)$/);
  if (afterOf) {
    value = afterOf[1];
  } else {
    value = value.replace(/^.*?\b(?:show|create|render|display|draw|make|generate|give|want|see)\b\s*/i, '');
  }
  value = value.replace(/\b(?:3d|three[- ]d|holographic|hologram|scene|viewer|model|render|projection|display|visual|please|me|us|my)\b/g, ' ');
  value = value.replace(/\b(?:detailed|realistic|real|authentic|accurate|nice|cool|awesome|beautiful|shiny|glowing|big|large|huge|giant|small|tiny|mini|miniature|blueprint|wireframe|solid|full)\b/g, ' ');
  value = value.replace(/\b(?:with|in|using)\b.*$/i, '');
  value = value.replace(/\b(?:a|an|the)\b/g, ' ');
  return value.replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
}

const SHAPE_LEFTOVER =
  /\b(cubes?|box(es)?|spheres?|balls?|globes?|cylinders?|tubes?|pipes?|cones?|pyramids?|torus|toruses|donuts?|doughnuts?|rings?|planes?|floors?|platforms?|icosahedrons?|octahedrons?|dodecahedrons?|diamonds?|d20s?|d12s?)\b/g;

function buildModel(subject: string, colorWord: string | null, fullText: string): BuiltModel {
  const cleaned = subject || 'abstract sculpture';
  let model: ModelEntry | undefined;
  let bestMatch = 0;
  for (const entry of MODEL_CATALOG) {
    for (const keyword of entry.keywords) {
      if (!hasWord(cleaned, keyword)) continue;
      const weight = keyword.replace(/[^a-z0-9]/gi, '').length;
      if (weight > bestMatch) {
        bestMatch = weight;
        model = entry;
      }
    }
  }
  const builder = model?.build ?? buildAbstract;
  const primary = colorWord ? colorHex(colorWord, model?.defaultColor ?? '#38d3ff') : model?.defaultColor ?? '#38d3ff';
  const accent =
    model?.accent && model.accent !== primary
      ? model.accent
      : shadeHex(primary, model?.accent ? -0.4 : 0.35);
  const scale = /\b(big|large|huge|giant)\b/.test(fullText)
    ? 1.35
    : /\b(small|tiny|mini|miniature)\b/.test(fullText)
      ? 0.7
      : 1;
  const objects = builder({ subject: cleaned, primary, accent, scale });
  return {
    name: titleCase(cleaned || model?.label || 'Abstract sculpture').slice(0, 60),
    kind: model?.label ?? 'abstract sculpture',
    objects,
  };
}

function mergePatch(base: SceneDocument, patch: ScenePatch): SceneDocument {
  const doc = patch.doc ? cloneDoc(patch.doc) : cloneDoc(base);
  if (patch.replace) doc.objects = [];
  if (patch.name !== undefined) doc.name = patch.name;
  if (patch.description !== undefined) doc.description = patch.description;
  if (patch.background !== undefined) doc.background = patch.background;
  if (patch.autoRotate !== undefined) doc.autoRotate = patch.autoRotate;
  if (patch.camera) {
    doc.camera = {
      position: patch.camera.position ?? doc.camera?.position,
      target: patch.camera.target ?? doc.camera?.target,
    };
  }
  if (patch.remove?.length) {
    if (patch.remove.includes('all') || patch.remove.includes('*')) {
      doc.objects = [];
    } else {
      const remove = new Set(patch.remove);
      doc.objects = doc.objects.filter((object) => !remove.has(object.id));
    }
  }
  if (patch.add?.length) {
    for (const item of patch.add) {
      doc.objects.push({
        ...item,
        id: item.id && !doc.objects.some((o) => o.id === item.id) ? item.id : `${item.type}-${Date.now().toString(36)}`,
        type: item.type,
        position: item.position ?? [0, 0, 0],
        rotation: item.rotation ?? defaultRotation(item.type),
        scale: item.scale ?? [1, 1, 1],
      });
    }
  }
  if (patch.update?.length) {
    for (const change of patch.update) {
      const targets = change.id ? doc.objects.filter((object) => object.id === change.id) : doc.objects;
      const { id: _ignoreId, ...rest } = change;
      for (const object of targets) Object.assign(object, rest);
    }
  }
  return doc;
}

/** Parts that must never be repainted (glass, rubber, brakes, chrome, lights…). */
const NOT_PAINT =
  /(glass|screen|window|windscreen|windshield|tyre|tire|rubber|brake|caliper|disc|rotor|chrome|rim\b|wheel|light|lamp|bulb|emissive|badge|logo|plate|grill|grille|interior|seat|belt|leather|carbon|mirror|exhaust|trim)/i;

/**
 * Pick the materials a "make it blue" request should paint.
 *
 * Most car exports name the body shell something like
 * `...PaintTNR_Material_004`, the Iron Man suit uses `Red` for its plating,
 * and anything else falls back to the largest opaque material in the model.
 */
function pickPaintTargets(
  materials: THREE.MeshStandardMaterial[],
  counts: Map<THREE.Material, number>,
): THREE.MeshStandardMaterial[] {
  const usable = materials.filter((material) => !NOT_PAINT.test(material.name));
  const painted = usable.filter((material) => /paint|carrosserie|bodywork|body_?colou?r/i.test(material.name));
  if (painted.length) return painted;

  const red = usable.filter((material) => /red/i.test(material.name));
  if (red.length) return red;

  let best: THREE.MeshStandardMaterial | null = null;
  let bestCount = -1;
  for (const material of usable) {
    const count = counts.get(material) ?? 0;
    if (count > bestCount) {
      best = material;
      bestCount = count;
    }
  }
  return best ? [best] : [];
}

export class SceneView {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene3d: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private root: THREE.Group | null = null;
  private spinner = new Map<string, THREE.Object3D>();
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private clock = new THREE.Clock();
  private frame: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private selectedId: string | null = null;
  private disposed = false;
  private built = false;
  private doc: SceneDocument | null = null;
  private glowMap: THREE.Texture | null = null;
  private shadowCatcher: THREE.Mesh | null = null;
  private models: SceneModelInfo[] = [];
  private modelGroup: THREE.Group | null = null;
  private modelToken = 0;
  private modelState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  private suitMask: SuitMask | null = null;
  private modelPaintBase = new Map<THREE.Material, THREE.Color>();
  private modelPaintTargets: THREE.MeshStandardMaterial[] = [];

  readonly openState = { value: false };

  constructor(private readonly opts: SceneViewOptions = {}) {}

  init(): void {
    if (this.built) return;
    this.built = true;

    $('scene-close').addEventListener('click', () => this.close());
    $('scene-reset').addEventListener('click', () => this.resetCamera());
    $('scene-save').addEventListener('click', () => void this.save());
    $('scene-spin').addEventListener('click', () => this.toggleSpin());
    $('scene-wire').addEventListener('click', () => this.toggleWireframe());
    $('scene-add-cube').addEventListener('click', () => this.addShape('box'));
    $('scene-add-sphere').addEventListener('click', () => this.addShape('sphere'));
    $('scene-remove-selected').addEventListener('click', () => this.removeSelected());
    $('scene-import').addEventListener('click', () => void this.importModelFile());
    $('scene-load').addEventListener('change', (event) => {
      const name = (event.target as HTMLSelectElement).value;
      if (name) void this.load(name);
    });
    $('scene-canvas').addEventListener('click', (event) => this.pick(event));
    $('scene-focus')?.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement | null)?.closest('button[data-focus]');
      if (!button) return;
      this.setFocus(((button as HTMLButtonElement).dataset.focus as SuitFocus) || 'full');
    });
    window.addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.stopLoop();
      else if (this.openState.value) this.startLoop();
    });

    window.jarvis?.scene?.on((event) => this.onEvent(event));
    void this.refreshSaved();
    void this.refreshModels();
  }

  /* ---------------------------------------------------------------- */
  /* public API                                                       */
  /* ---------------------------------------------------------------- */

  show(doc: SceneDocument): void {
    this.init();
    this.ensureRenderer();
    this.doc = cloneDoc(doc);
    this.openState.value = true;
    $('scene-view').classList.remove('hidden');
    $('scene-view').setAttribute('aria-hidden', 'false');
    // refreshMeta() intentionally skips a focused name field while the user is
    // typing. A brand-new scene is not being edited yet, so drop focus first.
    $<HTMLInputElement>('scene-name').blur();
    this.rebuild(true);
    this.refreshMeta();
    void this.attachModel();
    this.startLoop();
    this.sync();
    this.resize();
    // Do not steal focus from the chat box: follow-up commands are typed there,
    // and the scene name field is only edited on purpose.
    $<HTMLInputElement>('scene-name').blur();
    void this.refreshSaved();
  }

  applyPatch(patch: ScenePatch): void {
    if (!this.doc) {
      if (patch.doc) this.show(patch.doc);
      return;
    }
    this.init();
    this.ensureRenderer();
    this.doc = mergePatch(this.doc, patch);
    if (!this.openState.value) {
      this.openState.value = true;
      $('scene-view').classList.remove('hidden');
      $('scene-view').setAttribute('aria-hidden', 'false');
      this.startLoop();
      this.resize();
    }
    this.rebuild(false);
    this.refreshMeta();
    this.sync();
  }

  close(silent = false): void {
    this.openState.value = false;
    $('scene-view').classList.add('hidden');
    $('scene-view').setAttribute('aria-hidden', 'true');
    this.stopLoop();
    if (!silent) window.jarvis?.scene?.closed();
  }

  sync(): void {
    if (this.doc) window.jarvis?.scene?.sync(this.doc);
  }

  onEvent(event: SceneEvent): void {
    this.init();
    if (event.action === 'show' || event.action === 'replace') {
      this.show(event.doc);
      return;
    }
    if (event.action === 'patch') {
      this.applyPatch(event.patch);
      return;
    }
    if (event.action === 'close') this.close(true);
  }

  /**
   * Deterministic parser for common spoken scene commands. Returns a spoken
   * reply when handled, or null so the request continues to the AI model.
   */
  tryCommand(text: string): string | null {
    const raw = text.replace(/\s+/g, ' ').trim();
    const t = raw.toLowerCase();
    if (!t) return null;
    const shapes = parseShapes(t);
    const color = parseColor(t);
    const isOpen = this.openState.value && !!this.doc;
    const focusIntent = parseSuitFocus(t);
    const focusable = isOpen && !!this.doc?.model;

    /* close ---------------------------------------------------------- */
    // Anchored so "close the browser" or a sentence that merely contains the
    // word "close" never dismisses the 3D viewer.
    const plain = t.replace(/^(please|okay|ok|jarvis|hey jarvis)\s+/g, '').trim();
    const closeRe =
      /^(?:close|hide|dismiss|exit|shut(?:\s+down)?|get rid of)(?:\s+(?:it|this|that|the\s+(?:scene|3d scene|hologram|holographic (?:scene|display|projection)|viewer|display|projection)|scene|3d scene|hologram|holographic scene|viewer|display|projection))?$/;
    if (isOpen && closeRe.test(plain)) {
      this.close();
      return 'Scene closed.';
    }

    /* save ----------------------------------------------------------- */
    if (isOpen && /\bsave\b/.test(t) && /(scene|this|it|that|hologram|creation|model)/.test(t)) {
      const nameMatch = raw.match(/\b(?:as|called|named)\s+(.+)$/i);
      const name = nameMatch
        ? nameMatch[1].replace(/[.!?]+$/, '').replace(/^["'“”]+|["'“”]+$/g, '').trim()
        : this.doc?.name || 'Scene';
      void this.save(name);
      return `Saving the scene as ${name}.`;
    }

    /* load ----------------------------------------------------------- */
    if (/\b(load|open)\b/.test(t) && /\bscene\b/.test(t)) {
      const match = raw.match(/\b(?:load|open)\b.*?\bscene\b(?:\s+(?:called|named))?\s+(.+)$/i);
      if (match) {
        const name = match[1].replace(/[.!?]+$/, '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
        void this.load(name);
        return `Loading ${name}.`;
      }
    }

    /* create --------------------------------------------------------- */
    const createIntent = /\b(show|create|render|display|draw|make|generate|give me|i want|let me see)\b/.test(t);
    const sceneWord = /\b(3d|three[- ]d|hologram|holographic|model|scene|viewer|projection)\b/.test(t);
    const explicitShow = /\b(show me|show us|render|display|make me|create)\b/.test(t) && shapes.length > 0;
    // The built-in suit is famous enough that people ask for it without ever
    // saying "3D" or "model": "make me an iron man suit", "show the suit".
    // Media requests ("play the iron man trailer") must stay with the LLM.
    const knownSubject =
      /\b(iron ?man|ironman|mark \d+|war machine|avenger|armou?r(?:ed)? suit|suit of armou?r|(?:the )?suit|armou?r)\b/.test(t) &&
      !/\b(trailer|movie|film|song|music|video|clip|poster|wallpaper|game|comic|news)\b/.test(t);
    const carSubject =
      /\b(bmw|m4|car|cars|vehicle|automobile|coupe|sedan|supercar|sports car)\b/.test(t) &&
      !/\b(trailer|movie|film|song|music|video|clip|poster|wallpaper|game|comic|news|review)\b/.test(t);
    // "Make the car red" is a repaint of what is on screen, not a new scene.
    const repaintIntent = !!color && /\b(make|turn|colour|color|paint|repaint|set|change|tint)\b/.test(t);
    if (
      createIntent &&
      (sceneWord || explicitShow || knownSubject || carSubject) &&
      !(focusable && (focusIntent || repaintIntent)) &&
      !/\b(blender|software|program|application|app)\b/.test(t)
    ) {
      const subject = extractSubject(raw);
      const leftover = subject
        .replace(SHAPE_LEFTOVER, ' ')
        .replace(/\b(and|or|with)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const primitiveOnly = shapes.length > 0 && leftover === '';

      // Named objects (Iron Man suit, car, phone, dragon…) get a detailed
      // multi-part procedural model instead of a lone primitive.
      if (!primitiveOnly) {
        const asset = this.suitAsset(subject) ?? this.vehicleAsset(subject);
        if (asset) {
          // Asking for the model that is already up should not rebuild it and
          // wipe a paint job — just acknowledge (or apply the colour asked for).
          if (isOpen && this.doc?.model?.file === asset.file) {
            if (color) {
              this.doc.model.tint = `#${new THREE.Color(color).getHexString()}`;
              this.applyModelTint();
              this.sync();
              return `Repainting the ${asset.name} ${color}.`;
            }
            return `The ${asset.name} is already on the display.`;
          }
          this.show({
            version: 1,
            name: asset.name,
            description: 'Imported 3D asset — real geometry and textures.',
            background: '#050b16',
            objects: [],
            model: {
              file: asset.file,
              name: asset.name,
              // "show me a red car" arrives already painted.
              tint: color ? `#${new THREE.Color(color).getHexString()}` : undefined,
            },
            autoRotate: !/\b(stop|static|still)\b/.test(t),
          });
          return `Rendering the ${asset.name} model.`;
        }
        const built = buildModel(subject, color, raw);
        if (built.objects.length) {
          this.show({
            version: 1,
            name: built.name,
            description: `Procedurally generated ${built.kind}.`,
            background: '#050b16',
            objects: built.objects,
            autoRotate: !/\b(stop|static|still)\b/.test(t),
          });
          if (built.kind === 'armoured suit' && !this.models.length) {
            this.opts.onToast?.('Tip: press Import 3D to load a photoreal suit model.');
          }
          return `Rendering ${built.name}, ${built.objects.length} parts.`;
        }
      }

      const wanted = shapes.length ? shapes : ['box' as SceneShape];
      const objects: SceneObject[] = [];
      wanted.forEach((shape, index) => {
        const spread = wanted.length > 1 ? 2.5 : 0;
        const position: Vec3 = [index * spread - ((wanted.length - 1) * spread) / 2, 0, 0];
        const object = makeObject(shape, index, colorHex(color, PALETTE[index % PALETTE.length]), position);
        if (/\bwireframe\b/.test(t)) object.wireframe = true;
        if (/\bbig\b|\blarge\b/.test(t)) object.scale = [1.5, 1.5, 1.5];
        if (/\bsmall\b|\btiny\b/.test(t)) object.scale = [0.6, 0.6, 0.6];
        objects.push(object);
      });
      const name =
        objects.length === 1
          ? `${objects[0].type === 'box' ? 'Cube' : objects[0].type.replace(/^./, (c) => c.toUpperCase())}`
          : `${objects.length} object scene`;
      this.show({
        version: 1,
        name,
        description: 'Holographic scene created by voice command.',
        background: '#050b16',
        objects,
        autoRotate: !/\b(stop|static|still)\b/.test(t),
      });
      const list = wanted
        .map((shape) => (shape === 'box' ? 'cube' : shape))
        .join(' and ');
      return objects.length === 1
        ? `Rendering a ${color ? `${color} ` : ''}${list}.`
        : `Rendering ${list} on the holographic display.`;
    }

    if (!isOpen || !this.doc) return null;

    /* isolate a section ---------------------------------------------- */
    if (focusable && focusIntent) {
      if (this.modelState === 'loading') {
        // Still streaming in: remember the request so it applies on arrival.
        this.doc.model!.focus = focusIntent === 'full' ? undefined : focusIntent;
        this.refreshFocusUI();
        this.sync();
        return focusIntent === 'full'
          ? 'The suit is still loading; it will appear in full.'
          : `The suit is still loading — I will isolate the ${SUIT_FOCUS_LABEL[focusIntent]} as soon as it appears.`;
      }
      if (!this.suitMask?.available) {
        return this.modelState === 'failed'
          ? 'That model failed to load, so there is nothing to isolate.'
          : 'This model is not rigged, so I cannot isolate a section of it.';
      }
      this.setFocus(focusIntent);
      return focusIntent === 'full'
        ? 'Showing the whole suit again.'
        : `Isolating the ${SUIT_FOCUS_LABEL[focusIntent]}. The rest of the armour is transparent.`;
    }
    if (focusable && this.suitMask?.available && wantsGhostRest(t)) {
      return 'Which section — helmet, torso, arms, hands, legs or boots?';
    }

    /* background ----------------------------------------------------- */
    if (/\bbackground\b/.test(t) && color) {
      this.doc.background = color;
      this.rebuild(false);
      this.sync();
      return `Background set to ${color}.`;
    }

    /* spin ----------------------------------------------------------- */
    if (/\b(stop|pause|halt)\b/.test(t) && /\b(spin|spinning|rotat|turning|orbit)\b/.test(t)) {
      this.doc.autoRotate = false;
      for (const object of this.doc.objects) object.spin = [0, 0, 0];
      if (this.controls) this.controls.autoRotate = false;
      this.refreshMeta();
      this.sync();
      return 'Rotation stopped.';
    }
    if (/\b(spin|rotate|turn|orbit)\b/.test(t) && !/\b(color|colour|red|blue|green)\b/.test(t)) {
      const fast = /\bfast\b|\bquick\b/.test(t);
      // A real model has no procedural parts to spin — orbit it instead.
      if (this.doc.model && !this.doc.objects.length) {
        this.doc.autoRotate = true;
        if (this.controls) {
          this.controls.autoRotate = true;
          this.controls.autoRotateSpeed = fast ? 0.62 : 0.28;
        }
        this.refreshMeta();
        this.sync();
        return fast ? 'Orbiting faster.' : 'Orbiting the model.';
      }
      const speed = fast ? 1.6 : 0.8;
      this.doc.autoRotate = false;
      for (const object of this.doc.objects) object.spin = [0, speed, 0];
      this.sync();
      return 'Spinning the scene.';
    }

    /* reset ---------------------------------------------------------- */
    if (/\breset\b/.test(t) && /\b(view|camera|scene)\b/.test(t)) {
      this.resetCamera();
      return 'View reset.';
    }

    /* zoom ----------------------------------------------------------- */
    if (/\bzoom\b/.test(t) && this.camera && this.controls) {
      const inOut = /\bin\b|\bcloser\b/.test(t) ? 0.82 : /\bout\b|\bback\b/.test(t) ? 1.22 : 1;
      if (inOut !== 1) {
        const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(inOut);
        this.camera.position.copy(this.controls.target.clone().add(offset));
        this.controls.update();
        return inOut < 1 ? 'Zooming in.' : 'Zooming out.';
      }
    }

    /* colour --------------------------------------------------------- */
    if (this.doc.model && /\b(reset|original|default)\b/.test(t) && /\b(colou?r|suit|paint|tint)\b/.test(t)) {
      delete this.doc.model.tint;
      this.applyModelTint();
      this.sync();
      return 'Original paint restored.';
    }
    if (color && this.doc.model && /\b(make|turn|colour|color|paint|repaint|set|change|tint)\b/.test(t) && !shapes.length) {
      this.doc.model.tint = `#${new THREE.Color(color).getHexString()}`;
      this.applyModelTint();
      this.sync();
      return `Repainting it ${color}.`;
    }
    if (color && /\b(make|turn|colour|color|paint|set|change)\b/.test(t) && !shapes.length) {
      this.applyUpdate({ color });
      return `Changed the scene to ${color}.`;
    }
    if (color && shapes.length && /\b(make|turn|colour|color|paint|set|change)\b/.test(t)) {
      const ids = this.idsForShapes(shapes);
      if (!ids.length) return `There is no ${shapes[0]} in this scene.`;
      for (const id of ids) this.applyUpdate({ color }, id);
      return `Changed the ${shapes.map((s) => (s === 'box' ? 'cube' : s)).join(' and ')} to ${color}.`;
    }

    /* add ------------------------------------------------------------ */
    if (/\b(add|include|put)\b/.test(t) && shapes.length) {
      const shape = shapes[0];
      const shapeColor = color ?? PALETTE[this.doc.objects.length % PALETTE.length];
      const object = makeObject(shape, this.doc.objects.length, shapeColor);
      const spread = this.doc.objects.length * 0.8;
      object.position = [spread % 5 - 2, 0, Math.floor(spread / 5) * 1.2 - 1];
      this.applyPatchLocal({ add: [object] });
      const shapeName = shape === 'box' ? 'cube' : shape;
      return color ? `Added a ${color} ${shapeName}.` : `Added a ${shapeName}.`;
    }

    /* remove --------------------------------------------------------- */
    if (/\b(remove|delete|erase|get rid of)\b/.test(t)) {
      if (/\b(all|everything)\b/.test(t)) {
        this.applyPatchLocal({ remove: ['all'] });
        return 'Cleared all objects.';
      }
      if (shapes.length) {
        const ids = this.idsForShapes(shapes);
        if (!ids.length) return `There is no ${shapes[0]} in this scene.`;
        this.applyPatchLocal({ remove: ids });
        return `Removed the ${shapes.map((s) => (s === 'box' ? 'cube' : s)).join(' and ')}.`;
      }
      if (/\b(it|this|that|selected|selection)\b/.test(t)) {
        if (this.selectedId) {
          this.applyPatchLocal({ remove: [this.selectedId] });
          this.selectedId = null;
          return 'Removed the selected object.';
        }
        const last = this.doc.objects.at(-1);
        if (last) {
          this.applyPatchLocal({ remove: [last.id] });
          return 'Removed the last object.';
        }
      }
    }

    /* size ----------------------------------------------------------- */
    if (/\b(bigger|larger|grow|enlarge|scale up)\b/.test(t)) {
      this.scaleAll(1.35);
      return 'Enlarged.';
    }
    if (/\b(smaller|shrink|scale down|reduce)\b/.test(t)) {
      this.scaleAll(0.72);
      return 'Reduced.';
    }

    /* move ----------------------------------------------------------- */
    const direction = t.match(/\bmove\b.*?\b(up|down|left|right|forward|back|backward)\b/);
    if (direction) {
      const delta: Vec3 =
        direction[1] === 'up'
          ? [0, 1, 0]
          : direction[1] === 'down'
            ? [0, -1, 0]
            : direction[1] === 'left'
              ? [-1, 0, 0]
              : direction[1] === 'right'
                ? [1, 0, 0]
                : direction[1] === 'forward'
                  ? [0, 0, -1]
                  : [0, 0, 1];
      for (const object of this.doc.objects) {
        const p = object.position ?? [0, 0, 0];
        object.position = [p[0] + delta[0], p[1] + delta[1], p[2] + delta[2]];
      }
      this.rebuild(false);
      this.sync();
      return `Moved ${direction[1]}.`;
    }

    /* wireframe ------------------------------------------------------ */
    if (/\bwireframe\b/.test(t) || /\b(wire|mesh) (mode|view)\b/.test(t)) {
      const next = !this.doc.objects.every((object) => object.wireframe);
      for (const object of this.doc.objects) object.wireframe = next;
      this.rebuild(false);
      this.sync();
      return next ? 'Wireframe on.' : 'Wireframe off.';
    }

    return null;
  }

  /* ---------------------------------------------------------------- */
  /* scene construction                                               */
  /* ---------------------------------------------------------------- */

  private ensureRenderer(): void {
    if (this.renderer || this.disposed) return;
    const container = $('scene-canvas');
    if (!container) return;

    this.scene3d = new THREE.Scene();
    this.scene3d.background = new THREE.Color('#050b16');
    this.scene3d.fog = new THREE.FogExp2('#050b16', 0.022);

    this.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 500);
    this.camera.position.set(5, 4, 7);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setSize(container.clientWidth || 1, container.clientHeight || 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new RoomEnvironment();
    this.scene3d.environment = pmrem.fromScene(envScene, 0.04).texture;
    this.scene3d.environmentIntensity = 0.85;
    envScene.dispose();
    pmrem.dispose();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.autoRotateSpeed = 0.28;
    this.controls.minDistance = 2;
    this.controls.maxDistance = 60;
    this.controls.target.set(0, 0, 0);

    const hemi = new THREE.HemisphereLight(0x9fe6ff, 0x0a1220, 0.5);
    this.scene3d.add(hemi);
    const key = new THREE.DirectionalLight(0xfff2e0, 2.6);
    key.position.set(6, 9, 7);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -6;
    key.shadow.camera.right = 6;
    key.shadow.camera.top = 8;
    key.shadow.camera.bottom = -3;
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 40;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.025;
    key.shadow.radius = 3;
    this.scene3d.add(key);
    const fill = new THREE.DirectionalLight(0x8fc4ff, 1.1);
    fill.position.set(-6, 4, 5);
    this.scene3d.add(fill);
    const rim = new THREE.PointLight(0x38d3ff, 55, 40, 2);
    rim.position.set(-6, 3, -5);
    this.scene3d.add(rim);
    const bounce = new THREE.PointLight(0xffb27a, 14, 26, 2);
    bounce.position.set(3.5, 0.5, 4.5);
    this.scene3d.add(bounce);
    const specular = new THREE.PointLight(0xffffff, 70, 30, 2);
    specular.position.set(4, 6, 5);
    this.scene3d.add(specular);

    this.shadowCatcher = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShadowMaterial({ color: 0x000308, opacity: 0.55, transparent: true, depthWrite: false }),
    );
    this.shadowCatcher.rotation.x = -Math.PI / 2;
    this.shadowCatcher.receiveShadow = true;
    this.shadowCatcher.visible = false;
    this.scene3d.add(this.shadowCatcher);

    const grid = new THREE.GridHelper(40, 40, 0x1b7896, 0x0b2a3a);
    grid.position.y = -1.8;
    const gridMat = grid.material as THREE.Material;
    gridMat.transparent = true;
    gridMat.opacity = 0.38;
    this.scene3d.add(grid);

    for (const [radius, opacity] of [
      [6.5, 0.18],
      [10, 0.1],
      [14, 0.06],
    ]) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(radius, radius + 0.025, 128),
        new THREE.MeshBasicMaterial({
          color: 0x38d3ff,
          transparent: true,
          opacity,
          side: THREE.DoubleSide,
        }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = -1.79;
      this.scene3d.add(ring);
    }

    const starGeometry = new THREE.BufferGeometry();
    const starPositions = new Float32Array(1500 * 3);
    for (let i = 0; i < starPositions.length; i += 3) {
      const radius = 18 + Math.random() * 45;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      starPositions[i] = Math.sin(phi) * Math.cos(theta) * radius;
      starPositions[i + 1] = Math.abs(Math.cos(phi) * radius) * 0.6;
      starPositions[i + 2] = Math.sin(phi) * Math.sin(theta) * radius;
    }
    starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const stars = new THREE.Points(
      starGeometry,
      new THREE.PointsMaterial({ color: 0x73c7e8, size: 0.055, transparent: true, opacity: 0.55 }),
    );
    this.scene3d.add(stars);

    this.root = new THREE.Group();
    this.scene3d.add(this.root);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  private rebuild(resetCamera: boolean): void {
    if (!this.scene3d || !this.camera || !this.controls || !this.root || !this.doc) return;
    this.clearObjects();
    this.scene3d.background = new THREE.Color(this.doc.background || '#050b16');
    if (this.scene3d.fog) this.scene3d.fog.color.set(this.doc.background || '#050b16');

    for (const spec of this.doc.objects.slice(0, 160)) {
      const group = this.buildObject(spec);
      if (!group) continue;
      this.root.add(group);
      this.spinner.set(spec.id, group);
    }

    if (this.shadowCatcher) {
      this.updateShadowCatcher();
    }

    this.controls.autoRotate = this.doc.autoRotate !== false;
    if (resetCamera) this.frameCamera();
    else if (this.doc.camera) this.applyCamera();
    this.refreshObjectList();
  }

  private buildObject(spec: SceneObject): THREE.Group | null {
    try {
      const roundedBox = this.usesRoundedBox(spec);
      const geometry = this.geometryFor(spec);
      const baseColor = spec.color || '#38d3ff';
      const opacity = Math.max(0.05, Math.min(1, spec.opacity ?? 1));
      const metalness = Math.max(0, Math.min(1, spec.metalness ?? 0.5));
      const roughness = Math.max(0.02, Math.min(1, spec.roughness ?? 0.3));
      const glowHex = spec.emissive;
      const glowIntensity = glowHex ? Math.max(0, Math.min(4, spec.emissiveIntensity ?? 1.2)) : 0;
      const material = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color().setStyle(baseColor),
        metalness,
        roughness,
        clearcoat: metalness > 0.55 ? 1 : 0.15,
        clearcoatRoughness: metalness > 0.55 ? 0.07 : 0.55,
        envMapIntensity: 1.15,
        emissive: glowHex ? new THREE.Color().setStyle(glowHex) : new THREE.Color(0x000000),
        emissiveIntensity: glowIntensity,
        transparent: opacity < 1,
        opacity,
        wireframe: spec.wireframe === true,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.sceneId = spec.id;
      mesh.castShadow = !spec.wireframe && spec.type !== 'plane' && opacity > 0.6;
      mesh.receiveShadow = true;

      const group = new THREE.Group();
      group.userData.sceneId = spec.id;
      group.add(mesh);

      if (glowHex && glowIntensity >= 0.9) {
        const halo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: this.glowTexture(),
            color: new THREE.Color().setStyle(glowHex),
            transparent: true,
            opacity: Math.min(0.75, 0.3 + glowIntensity * 0.14),
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        );
        const partScale = vec(spec.scale, [1, 1, 1]);
        const sx = Math.max(0.02, Math.abs(partScale[0]));
        const sy = Math.max(0.02, Math.abs(partScale[1]));
        const worldHalo = Math.max(0.1, Math.min(0.5, Math.max(sx, sy) * 1.6));
        halo.scale.set(worldHalo / sx, worldHalo / sy, 1);
        halo.userData.sceneId = spec.id;
        group.add(halo);
      }

      if (!spec.wireframe && spec.type !== 'plane' && !roundedBox && spec.edges === true) {
        try {
          const edges = new THREE.LineSegments(
            new THREE.EdgesGeometry(geometry, 30),
            new THREE.LineBasicMaterial({
              color: new THREE.Color().setStyle(shadeHex(baseColor, 0.25)),
              transparent: true,
              opacity: 0.16,
            }),
          );
          edges.userData.sceneId = spec.id;
          group.add(edges);
        } catch {
          /* edges are decorative */
        }
      }

      const position = vec(spec.position, [0, 0, 0]);
      const rotation = vec(spec.rotation, defaultRotation(spec.type));
      const scale = vec(spec.scale, [1, 1, 1]);
      group.position.set(position[0], position[1], position[2]);
      group.rotation.set(rotation[0], rotation[1], rotation[2]);
      group.scale.set(Math.max(0.02, scale[0]), Math.max(0.02, scale[1]), Math.max(0.02, scale[2]));
      return group;
    } catch (err) {
      console.warn('Could not build 3D object', spec, err);
      return null;
    }
  }

  private glowTexture(): THREE.Texture {
    if (this.glowMap) return this.glowMap;
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      gradient.addColorStop(0, 'rgba(255,255,255,1)');
      gradient.addColorStop(0.16, 'rgba(255,255,255,0.7)');
      gradient.addColorStop(0.42, 'rgba(255,255,255,0.18)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, size, size);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.glowMap = texture;
    return texture;
  }

  private async refreshModels(): Promise<void> {
    try {
      this.models = (await window.jarvis.scene.models()) ?? [];
    } catch {
      this.models = [];
    }
  }

  private async importModelFile(): Promise<void> {
    try {
      const result = await window.jarvis.scene.importModel();
      if (!result.ok) {
        if (!result.canceled) this.opts.onToast?.(result.error || 'Could not import that file.', true);
        return;
      }
      if (!result.file) return;
      await this.refreshModels();
      const name = result.name || 'Imported model';
      this.show({
        version: 1,
        name,
        description: 'Imported 3D model — real geometry and textures.',
        background: '#050b16',
        objects: [],
        model: { file: result.file, name },
        autoRotate: true,
      });
      this.opts.onToast?.(`Imported ${name}. Say "save this scene" to keep it.`);
    } catch (err) {
      this.opts.onToast?.((err as Error).message || 'Import failed.', true);
    }
  }

  /** Load the document's GLB/GLTF/FBX asset into the scene. */
  private async attachModel(): Promise<void> {
    const spec = this.doc?.model;
    this.clearModel();
    if (!spec || !this.root) return;
    this.modelState = 'loading';
    const token = ++this.modelToken;
    try {
      const url = window.jarvis.scene.modelUrl(spec.file);
      const group = /\.fbx$/i.test(spec.file)
        ? await this.loadFbxModel(spec.file, url)
        : (await new GLTFLoader().loadAsync(url)).scene;
      if (token !== this.modelToken || !this.root) {
        disposeObject3D(group);
        return;
      }
      const maxAnisotropy = this.renderer?.capabilities.getMaxAnisotropy() ?? 1;
      group.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!(mesh as unknown as { isMesh?: boolean }).isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        for (const material of materials) {
          const standard = material as THREE.MeshStandardMaterial;
          if ('envMapIntensity' in standard) standard.envMapIntensity = 1.25;
          const maps = standard as unknown as Record<string, THREE.Texture | null | undefined>;
          for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) {
            const texture = maps[key];
            if (texture && 'anisotropy' in texture) texture.anisotropy = maxAnisotropy;
          }
          material.needsUpdate = true;
        }
      });
      group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(group);
      const size = box.getSize(new THREE.Vector3());
      const targetHeight = 3.1 * Math.max(0.2, Math.min(4, spec.scale ?? 1));
      // People-shaped assets are framed by height; long, low ones (cars,
      // bikes) by their longest side so they don't tower over the room.
      const span = Math.max(size.x, size.z);
      const basis = span > size.y * 1.35 ? span : size.y;
      const scale = targetHeight / Math.max(0.0001, basis);
      group.scale.setScalar(scale);
      group.updateMatrixWorld(true);
      const fit = new THREE.Box3().setFromObject(group);
      const center = fit.getCenter(new THREE.Vector3());
      group.position.x -= center.x;
      group.position.z -= center.z;
      group.position.y -= fit.min.y;
      group.rotation.y = spec.rotationY ?? 0;
      this.root.add(group);
      this.modelGroup = group;
      this.applyModelTint();
      // Bake body-section information so "show me the hands" can ghost the rest.
      this.suitMask = new SuitMask(group);
      if (this.suitMask.prepare()) {
        this.suitMask.apply(this.doc?.model?.focus && this.doc.model.focus !== 'full' ? this.doc.model.focus : 'full');
      } else {
        this.suitMask = null;
        // Unrigged model: section isolation is unavailable, so drop any
        // request that was queued while the file was still loading.
        if (this.doc?.model?.focus) {
          this.doc.model.focus = undefined;
          this.refreshFocusUI();
        }
      }
      this.modelState = 'ready';
      this.refreshMeta();
      this.updateShadowCatcher();
      this.frameCamera();
    } catch (err) {
      this.modelState = 'failed';
      console.warn('Could not load 3D model', spec.file, err);
      this.opts.onToast?.(`Could not load ${spec.name || spec.file}.`, true);
    }
  }

  /** FBX + Substance export: build PBR materials from the sibling textures folder. */
  private async loadFbxModel(file: string, url: string): Promise<THREE.Group> {
    const object = await new FBXLoader().loadAsync(url);
    object.traverse((child) => {
      const light = child as unknown as { isLight?: boolean };
      if (light.isLight) child.visible = false;
    });
    const textures = await window.jarvis.scene.modelTextures(file).catch(() => [] as string[]);
    const urlFor = (rel: string): string =>
      `jarvis-model://models/${rel
        .split('/')
        .filter(Boolean)
        .map((part) => encodeURIComponent(part))
        .join('/')}`;
    const files = textures.map((rel) => ({
      rel,
      name: (rel.split('/').pop() ?? '').toLowerCase(),
    }));

    const names = new Set<string>();
    object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!(mesh as unknown as { isMesh?: boolean }).isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        if (material?.name) names.add(material.name);
      }
    });

    const built = new Map<string, THREE.MeshStandardMaterial>();
    for (const name of names) {
      built.set(name, await this.fbxMaterial(name, files, urlFor));
    }
    const fallback = built.values().next().value as THREE.MeshStandardMaterial | undefined;

    object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!(mesh as unknown as { isMesh?: boolean }).isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const next = materials.map((material) => built.get(material?.name ?? '') ?? fallback);
      for (const material of materials) material?.dispose();
      if (next.length && next.every(Boolean)) {
        mesh.material = Array.isArray(mesh.material) ? (next as THREE.MeshStandardMaterial[]) : (next[0] as THREE.MeshStandardMaterial);
      }
    });
    return object;
  }

  private async fbxMaterial(
    name: string,
    files: Array<{ rel: string; name: string }>,
    urlFor: (rel: string) => string,
  ): Promise<THREE.MeshStandardMaterial> {
    // Eyepieces: keep them clear so the glowing "Lights" material shows through.
    if (/glass|visor|lens/i.test(name)) {
      return new THREE.MeshStandardMaterial({
        name,
        color: 0xcfe4ff,
        metalness: 0.15,
        roughness: 0.06,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
      });
    }
    const key = /arc/i.test(name)
      ? 'arc'
      : /red/i.test(name)
        ? 'red'
        : /gold/i.test(name)
          ? 'gold'
          : /silver/i.test(name)
            ? 'silver'
            : /light/i.test(name)
              ? 'lights'
              : '';
    const find = (kind: RegExp): string | null => {
      const scoped = key ? files.find((f) => kind.test(f.name) && f.name.includes(key)) : undefined;
      return (scoped ?? files.find((f) => kind.test(f.name)))?.rel ?? null;
    };
    const baseRel = find(/base_?co|albedo|diffuse/);
    const normalRel = find(/normal/);
    const roughRel = find(/rough/);
    const metalRel = find(/metal/);

    const [base, normal, rough, metal] = await Promise.all([
      baseRel ? this.loadModelTexture(urlFor(baseRel), true, 2048) : null,
      normalRel ? this.loadModelTexture(urlFor(normalRel), false, 2048) : null,
      roughRel ? this.loadModelTexture(urlFor(roughRel), false, 1024) : null,
      metalRel ? this.loadModelTexture(urlFor(metalRel), false, 1024) : null,
    ]);

    const fallback =
      key === 'gold' ? '#c9a227' : key === 'silver' ? '#c8ccd2' : key === 'arc' || key === 'lights' ? '#bfefff' : '#9e1b24';
    const material = new THREE.MeshStandardMaterial({
      name,
      color: base ? 0xffffff : new THREE.Color(fallback),
      metalness: metal ? 1 : key === 'gold' || key === 'silver' ? 1 : 0.85,
      roughness: rough ? 1 : key === 'gold' ? 0.28 : 0.4,
      map: base,
      normalMap: normal,
      roughnessMap: rough,
      metalnessMap: metal,
    });
    if (key === 'arc' || key === 'lights') {
      material.emissive = new THREE.Color(0xffffff);
      material.emissiveMap = base;
      material.emissiveIntensity = key === 'arc' ? 1.7 : 1.1;
      material.metalness = 0.35;
      material.roughness = 0.5;
    }
    return material;
  }

  /** Decode + downscale a texture so 4K Substance maps fit in GPU memory. */
  private async loadModelTexture(url: string, srgb: boolean, max: number): Promise<THREE.Texture | null> {
    try {
      const response = await fetch(url);
      if (!response.ok) return null;
      const bitmap = await createImageBitmap(await response.blob());
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        bitmap.close();
        return null;
      }
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      texture.anisotropy = this.renderer?.capabilities.getMaxAnisotropy() ?? 1;
      texture.needsUpdate = true;
      return texture;
    } catch (err) {
      console.warn('Model texture failed', url, err);
      return null;
    }
  }

  /** Recolour the imported suit's red plating (or every part if it has none). */
  private applyModelTint(): void {
    const tint = this.doc?.model?.tint;
    if (!this.modelGroup) return;

    const materials: THREE.MeshStandardMaterial[] = [];
    const counts = new Map<THREE.Material, number>();
    this.modelGroup.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!(mesh as unknown as { isMesh?: boolean }).isMesh) return;
      const list = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const material of list) {
        if (!material) continue;
        if (!materials.includes(material as THREE.MeshStandardMaterial)) {
          materials.push(material as THREE.MeshStandardMaterial);
        }
      }
      // Count how much of the model each material covers, for the fallback.
      const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
      const groups = geometry?.groups ?? [];
      const indexCount = geometry?.index?.count ?? 0;
      if (groups.length && indexCount) {
        for (const group of groups) {
          const material = Array.isArray(mesh.material)
            ? mesh.material[group.materialIndex ?? 0]
            : mesh.material;
          if (material) counts.set(material, (counts.get(material) ?? 0) + group.count);
        }
      } else {
        for (const material of list) {
          if (material) counts.set(material, (counts.get(material) ?? 0) + indexCount);
        }
      }
    });

    // Remember the colours the artist chose before the first repaint, so
    // "restore the original colour" is exact.
    for (const material of materials) {
      if (!this.modelPaintBase.has(material)) this.modelPaintBase.set(material, material.color.clone());
    }
    if (!this.modelPaintTargets.length) this.modelPaintTargets = pickPaintTargets(materials, counts);

    if (!tint) {
      for (const material of materials) {
        material.color.copy(this.modelPaintBase.get(material) ?? new THREE.Color(0xffffff));
      }
      return;
    }
    const colour = new THREE.Color(tint);
    for (const material of this.modelPaintTargets) material.color.copy(colour);
  }

  private clearModel(): void {
    this.modelToken += 1;
    this.modelState = 'idle';
    this.suitMask = null;
    this.modelPaintBase.clear();
    this.modelPaintTargets = [];
    if (this.modelGroup && this.root) {
      this.root.remove(this.modelGroup);
      disposeObject3D(this.modelGroup);
    }
    this.modelGroup = null;
    this.refreshFocusUI();
  }

  private updateShadowCatcher(): void {
    if (!this.shadowCatcher || !this.root) return;
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) {
      this.shadowCatcher.visible = false;
      return;
    }
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    this.shadowCatcher.position.set(center.x, box.min.y - 0.006, center.z);
    this.shadowCatcher.scale.set(Math.max(1.5, size.x * 2.1), Math.max(1.5, size.z * 2.1), 1);
    this.shadowCatcher.visible = true;
  }

  /** A real model on disk wins over procedural geometry for suit requests. */
  private suitAsset(subject: string): SceneModelInfo | null {
    if (!this.models.length) return null;
    const s = subject.toLowerCase();
    if (!/\b(iron ?man|ironman|armou?r(?:ed)? suit|suit of armou?r|(?:the )?suit|mark \d+|war machine|avenger)\b/i.test(s)) {
      return null;
    }
    // War Machine is a different suit — never substitute Iron Man for it.
    if (/\bwar machine\b/.test(s)) {
      return this.models.find((model) => /war\s*machine/i.test(model.name)) ?? null;
    }
    const named = this.models.find((model) => /iron|suit|mark|armou?r|man/i.test(model.name));
    return named ?? null;
  }

  /** "Display a BMW car" uses the imported car model when one is available. */
  private vehicleAsset(subject: string): SceneModelInfo | null {
    if (!this.models.length) return null;
    const s = subject.toLowerCase();
    if (!/\b(bmw|m4|car|cars|vehicle|automobile|coupe|sedan|supercar|sports car|auto)\b/i.test(s)) return null;
    // A named brand beats the generic word "car" if several vehicles exist.
    const brand = this.models.find((model) => {
      const name = model.name.toLowerCase();
      if (/\bbmw\b/i.test(s) && name.includes('bmw')) return true;
      if (/\bm4\b/i.test(s) && name.includes('m4')) return true;
      return false;
    });
    if (brand) return brand;
    return this.models.find((model) => /\b(bmw|m4|car|vehicle|auto|coupe)\b/i.test(model.name)) ?? null;
  }

  private usesRoundedBox(spec: SceneObject): boolean {
    if (spec.type !== 'box') return false;
    const scale = spec.scale ?? [1, 1, 1];
    return Math.min(Math.abs(scale[0]), Math.abs(scale[1]), Math.abs(scale[2])) >= 0.07;
  }

  private geometryFor(spec: SceneObject): THREE.BufferGeometry {
    switch (spec.type) {
      case 'sphere':
        return new THREE.SphereGeometry(1, 48, 32);
      case 'capsule':
        return new THREE.CapsuleGeometry(0.55, 1, 10, 28);
      case 'cylinder':
        return new THREE.CylinderGeometry(0.72, 0.72, 1.8, 40, 1);
      case 'cone':
        return new THREE.ConeGeometry(0.9, 1.9, 40, 1);
      case 'torus':
        return new THREE.TorusGeometry(0.95, 0.3, 20, 64);
      case 'torusKnot':
        return new THREE.TorusKnotGeometry(0.75, 0.2, 120, 20);
      case 'plane':
        return new THREE.PlaneGeometry(3, 3, 1, 1);
      case 'ring':
        return new THREE.RingGeometry(0.55, 1, 64);
      case 'icosahedron':
        return new THREE.IcosahedronGeometry(1.05, 0);
      case 'octahedron':
        return new THREE.OctahedronGeometry(1.05, 0);
      case 'dodecahedron':
        return new THREE.DodecahedronGeometry(1.05, 0);
      case 'wedge': {
        const wedge = new THREE.CylinderGeometry(0.7071, 0.389, 1, 4, 1);
        wedge.rotateY(Math.PI / 4);
        const flat = wedge.toNonIndexed();
        flat.computeVertexNormals();
        return flat;
      }
      case 'box':
      default:
        return this.usesRoundedBox(spec)
          ? new RoundedBoxGeometry(1, 1, 1, 3, 0.1)
          : new THREE.BoxGeometry(1, 1, 1);
    }
  }

  private clearObjects(): void {
    if (!this.root) return;
    this.clearModel();
    for (const child of [...this.root.children]) {
      this.root.remove(child);
      child.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material?.dispose();
      });
    }
    this.spinner.clear();
  }

  private frameCamera(): void {
    if (!this.root || !this.camera || !this.controls) return;
    if (this.doc?.camera?.position) {
      this.applyCamera();
      return;
    }
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) {
      this.camera.position.set(5, 4, 7);
      this.controls.target.set(0, 0, 0);
      this.controls.update();
      return;
    }
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(1.2, size.length() * 0.52);
    this.controls.target.copy(center);
    this.camera.position.set(center.x + radius * 1.5, center.y + radius * 0.18, center.z + radius * 1.75);
    this.controls.update();
  }

  private applyCamera(): void {
    if (!this.camera || !this.controls || !this.doc?.camera) return;
    const position = this.doc.camera.position;
    const target = this.doc.camera.target;
    if (position) this.camera.position.set(position[0], position[1], position[2]);
    if (target) this.controls.target.set(target[0], target[1], target[2]);
    this.controls.update();
  }

  resetCamera(): void {
    if (!this.doc) return;
    this.doc.camera = undefined;
    this.frameCamera();
    this.sync();
  }

  /** Keep one body section solid; the rest of the armour becomes glass. */
  setFocus(focus: SuitFocus): void {
    if (!this.doc?.model) return;
    // Requests made while the file streams in are honoured when it arrives,
    // but an unrigged model cannot isolate anything.
    if (this.modelState !== 'loading' && !this.suitMask?.available) return;
    this.doc.model.focus = focus === 'full' ? undefined : focus;
    this.suitMask?.apply(focus);
    this.refreshFocusUI();
    this.refreshMeta();
    this.sync();
  }

  /* ---------------------------------------------------------------- */
  /* edits                                                            */
  /* ---------------------------------------------------------------- */

  private applyPatchLocal(patch: ScenePatch): void {
    if (!this.doc) return;
    this.applyPatch(patch);
  }

  private applyUpdate(change: Partial<SceneObject>, id?: string): void {
    this.applyPatchLocal({ update: [id ? { ...change, id } : change] });
  }

  private idsForShapes(shapes: SceneShape[]): string[] {
    if (!this.doc) return [];
    return this.doc.objects.filter((object) => shapes.includes(object.type)).map((object) => object.id);
  }

  private scaleAll(factor: number): void {
    if (!this.doc) return;
    for (const object of this.doc.objects) {
      const scale = object.scale ?? [1, 1, 1];
      object.scale = [scale[0] * factor, scale[1] * factor, scale[2] * factor].map((v) =>
        Math.max(0.05, Math.min(20, v)),
      ) as Vec3;
    }
    this.rebuild(false);
    this.sync();
  }

  addShape(shape: SceneShape): void {
    if (!this.doc) {
      this.show({
        version: 1,
        name: 'Holographic scene',
        objects: [makeObject(shape, 0, '#38d3ff')],
        autoRotate: true,
        background: '#050b16',
      });
      return;
    }
    const object = makeObject(shape, this.doc.objects.length, PALETTE[this.doc.objects.length % PALETTE.length]);
    object.position = [this.doc.objects.length * 1.9 - 2, 0, 0];
    this.applyPatchLocal({ add: [object] });
  }

  removeSelected(): void {
    if (!this.doc) return;
    if (this.selectedId) {
      this.applyPatchLocal({ remove: [this.selectedId] });
      this.selectedId = null;
      return;
    }
    const last = this.doc.objects.at(-1);
    if (last) this.applyPatchLocal({ remove: [last.id] });
  }

  toggleSpin(): void {
    if (!this.doc) return;
    this.doc.autoRotate = this.doc.autoRotate === false;
    if (this.controls) this.controls.autoRotate = this.doc.autoRotate;
    this.refreshMeta();
    this.sync();
  }

  toggleWireframe(): void {
    if (!this.doc) return;
    const next = !this.doc.objects.every((object) => object.wireframe);
    for (const object of this.doc.objects) object.wireframe = next;
    this.rebuild(false);
    this.sync();
  }

  /* ---------------------------------------------------------------- */
  /* storage                                                          */
  /* ---------------------------------------------------------------- */

  async save(nameOverride?: string): Promise<void> {
    if (!this.doc) return;
    const input = $<HTMLInputElement>('scene-name');
    const name = (nameOverride || input.value || this.doc.name || 'Scene').trim();
    this.doc.name = name;
    this.refreshMeta();
    const result: SceneSaveResult = await window.jarvis.scene.save(this.doc, name);
    if (result.ok) {
      this.opts.onToast?.(`Scene saved as “${result.name ?? name}”.`);
      // refreshMeta() deliberately leaves a focused name field alone, so a
      // voice save would otherwise keep showing the old name.
      input.value = result.name ?? name;
      this.sync();
      await this.refreshSaved();
    } else {
      this.opts.onToast?.(result.error || 'Could not save scene.', true);
    }
  }

  async load(name: string): Promise<void> {
    const result = await window.jarvis.scene.load(name);
    if (!result.ok || !result.doc) {
      this.opts.onToast?.(result.error || 'Could not load scene.', true);
      return;
    }
    this.show(result.doc);
    this.opts.onToast?.(`Loaded “${result.doc.name}”.`);
  }

  async refreshSaved(): Promise<void> {
    const select = document.getElementById('scene-load') as HTMLSelectElement | null;
    if (!select) return;
    try {
      const items: SceneListItem[] = await window.jarvis.scene.list();
      select.innerHTML = '';
      const first = document.createElement('option');
      first.value = '';
      first.textContent = items.length ? 'Load saved scene…' : 'No saved scenes yet';
      select.appendChild(first);
      for (const item of items) {
        const option = document.createElement('option');
        option.value = item.name;
        option.textContent = `${item.name} · ${item.objects} obj`;
        select.appendChild(option);
      }
      select.disabled = !items.length;
    } catch {
      /* saved scenes are optional */
    }
  }

  /* ---------------------------------------------------------------- */
  /* UI                                                               */
  /* ---------------------------------------------------------------- */

  private refreshMeta(): void {
    if (!this.doc) return;
    const title = $('scene-title');
    const sub = $('scene-sub');
    const count = $('scene-object-count');
    const nameInput = $<HTMLInputElement>('scene-name');
    if (title) title.textContent = this.doc.name || 'Holographic scene';
    if (sub) {
      const base = this.doc.description || 'Live holographic projection';
      const focus = this.doc.model?.focus;
      sub.textContent = focus ? `${base} · ${SUIT_FOCUS_LABEL[focus]} isolated` : base;
    }
    if (count) {
      const parts = this.doc.objects.length;
      const model = this.doc.model;
      count.textContent = model
        ? `${parts} OBJECT${parts === 1 ? '' : 'S'} + MODEL`
        : `${parts} OBJECT${parts === 1 ? '' : 'S'}`;
    }
    if (nameInput && document.activeElement !== nameInput) nameInput.value = this.doc.name || '';
    const spin = $('scene-spin');
    if (spin) spin.classList.toggle('active', this.doc.autoRotate !== false);
    const wire = $('scene-wire');
    if (wire) wire.classList.toggle('active', this.doc.objects.length > 0 && this.doc.objects.every((o) => o.wireframe));
    this.refreshFocusUI();
    $('scene-view').style.setProperty('--scene-bg', this.doc.background || '#050b16');
  }

  /** Show the section buttons only when the model can honour them. */
  private refreshFocusUI(): void {
    const bar = document.getElementById('scene-focus');
    if (!bar) return;
    const usable = this.modelState === 'idle' || this.modelState === 'loading' || !!this.suitMask?.available;
    bar.classList.toggle('visible', !!this.doc?.model && this.modelState !== 'failed' && usable);
    const current = this.doc?.model?.focus ?? 'full';
    for (const button of bar.querySelectorAll<HTMLButtonElement>('button[data-focus]')) {
      button.classList.toggle('active', (button.dataset.focus ?? 'full') === current);
    }
  }

  private refreshObjectList(): void {
    const list = document.getElementById('scene-objects');
    if (!list || !this.doc) return;
    list.innerHTML = '';
    if (this.doc.model) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'scene-object';
      const dot = document.createElement('span');
      dot.className = 'scene-object-dot';
      dot.style.background = '#ffd27a';
      dot.style.boxShadow = '0 0 10px #ffd27a';
      const name = document.createElement('span');
      name.className = 'scene-object-name';
      name.textContent = this.doc.model.name || this.doc.model.file;
      const type = document.createElement('span');
      type.className = 'scene-object-type';
      type.textContent = 'MODEL';
      row.append(dot, name, type);
      row.addEventListener('click', () => {
        this.opts.onToast?.('Imported 3D asset — real-time PBR rendering.');
      });
      list.appendChild(row);
    }
    const counts = new Map<string, number>();
    for (const object of this.doc.objects) {
      const base = object.label || (object.type === 'box' ? 'Cube' : object.type.replace(/^./, (c) => c.toUpperCase()));
      const seen = (counts.get(base) ?? 0) + 1;
      counts.set(base, seen);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `scene-object${this.selectedId === object.id ? ' selected' : ''}`;
      const dot = document.createElement('span');
      dot.className = 'scene-object-dot';
      dot.style.background = object.color || '#38d3ff';
      dot.style.boxShadow = `0 0 10px ${object.color || '#38d3ff'}`;
      const name = document.createElement('span');
      name.className = 'scene-object-name';
      name.textContent = seen > 1 ? `${base} ${seen}` : base;
      const type = document.createElement('span');
      type.className = 'scene-object-type';
      type.textContent = object.type === 'box' ? 'CUBE' : object.type.toUpperCase();
      row.append(dot, name, type);
      row.addEventListener('click', () => {
        this.selectedId = object.id;
        this.refreshObjectList();
      });
      list.appendChild(row);
    }
  }

  private pick(event: MouseEvent): void {
    if (!this.renderer || !this.camera || !this.root) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.root.children, true);
    const hit = hits.find((entry) => entry.object.userData.sceneId || entry.object.parent?.userData.sceneId);
    const id =
      (hit?.object.userData.sceneId as string | undefined) ||
      (hit?.object.parent?.userData.sceneId as string | undefined) ||
      null;
    this.selectedId = id;
    this.refreshObjectList();
  }

  /* ---------------------------------------------------------------- */
  /* animation                                                        */
  /* ---------------------------------------------------------------- */

  private startLoop(): void {
    if (this.frame !== null || !this.openState.value) return;
    this.clock.start();
    const tick = () => {
      if (!this.openState.value) {
        this.frame = null;
        return;
      }
      const delta = Math.min(0.05, this.clock.getDelta());
      this.controls?.update();
      for (const object of this.doc?.objects ?? []) {
        if (!object.spin) continue;
        const group = this.spinner.get(object.id);
        if (!group) continue;
        group.rotation.x += object.spin[0] * delta;
        group.rotation.y += object.spin[1] * delta;
        group.rotation.z += object.spin[2] * delta;
      }
      if (this.renderer && this.scene3d && this.camera) this.renderer.render(this.scene3d, this.camera);
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private resize(): void {
    if (!this.renderer || !this.camera) return;
    const container = $('scene-canvas');
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    // Update the inline style too: the renderer is first sized while the
    // viewer is hidden, which leaves an inline 1x1 style on the canvas that
    // a CSS width/height alone would keep overriding.
    this.renderer.setSize(width, height);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }
}
