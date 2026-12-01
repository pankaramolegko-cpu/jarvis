import type { SceneDocument, SceneObject, SceneShape, Vec3 } from './types';

/* ------------------------------------------------------------------ */
/* Curated multi-part 3D models                                        */
/*                                                                     */
/* These are composed from primitives so they can be built instantly,   */
/* saved, edited and animated with the normal scene tools. Every model  */
/* is a recognisable silhouette built from many parts rather than a     */
/* single cube.                                                         */
/* ------------------------------------------------------------------ */

export type ModelId =
  | 'ironman'
  | 'humanoid'
  | 'car'
  | 'spaceship'
  | 'sword'
  | 'house'
  | 'tree'
  | 'chair'
  | 'table'
  | 'drone';

export interface ModelDefinition {
  id: ModelId;
  label: string;
  description: string;
  pattern: RegExp;
}

export const MODELS: ModelDefinition[] = [
  {
    id: 'ironman',
    label: 'Iron Man armour',
    description: 'Red-and-gold powered armour with an arc reactor.',
    pattern:
      /\b(iron ?man|ironman|stark|mark (?:[ivxlcdm]+|\d{1,3})|hulkbuster|exo ?suit|powered suit|nano ?suit|armou?red suit|suit of armou?r|superhero suit|suit)\b/i,
  },
  {
    id: 'humanoid',
    label: 'Robot / humanoid',
    description: 'A jointed humanoid figure with a glowing visor.',
    pattern: /\b(humanoid|android|robot|automaton|mech|mecha|cyborg|droid|golem)\b/i,
  },
  {
    id: 'car',
    label: 'Sports car',
    description: 'A low-slung sports car with wheels and lit lamps.',
    pattern: /\b(car|sports car|supercar|race car|racing car|automobile|sedan|vehicle)\b/i,
  },
  {
    id: 'spaceship',
    label: 'Starfighter',
    description: 'A winged starfighter with lit engines.',
    pattern: /\b(spaceship|space ship|starship|starfighter|spacecraft|space craft|fighter ship|shuttle|rocket|ufo|flying saucer)\b/i,
  },
  {
    id: 'sword',
    label: 'Energy sword',
    description: 'A long blade with a guard, grip and glowing edge.',
    pattern: /\b(sword|katana|longsword|broadsword|blade|lightsaber|light saber|excalibur)\b/i,
  },
  {
    id: 'house',
    label: 'House',
    description: 'A small house with a roof, door, windows and chimney.',
    pattern: /\b(house|home|cottage|cabin|hut|building)\b/i,
  },
  {
    id: 'tree',
    label: 'Tree',
    description: 'A trunk with layered foliage.',
    pattern: /\b(tree|pine|oak|forest|evergreen)\b/i,
  },
  {
    id: 'chair',
    label: 'Chair',
    description: 'A four-legged chair with a backrest.',
    pattern: /\b(chair|seat|stool)\b/i,
  },
  {
    id: 'table',
    label: 'Table',
    description: 'A four-legged table.',
    pattern: /\b(table|desk|workbench)\b/i,
  },
  {
    id: 'drone',
    label: 'Drone',
    description: 'A quadcopter with four rotors and a camera eye.',
    pattern: /\b(drone|quadcopter|quadrocopter|quad copter)\b/i,
  },
];

export function isModelId(value: unknown): value is ModelId {
  return MODELS.some((model) => model.id === value);
}

/** Find a curated model mentioned anywhere in a sentence. */
export function resolveModel(text: string): ModelId | null {
  const clean = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  // Longest / most specific first: "iron man suit" must win over "suit".
  for (const model of MODELS) {
    if (model.pattern.test(clean)) return model.id;
  }
  return null;
}

export function modelLabel(id: ModelId): string {
  return MODELS.find((model) => model.id === id)?.label ?? '3D model';
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const NAMED_COLORS: Record<string, string> = {
  red: '#c1132b',
  blue: '#2f7dd1',
  cyan: '#38d3ff',
  teal: '#2dd4bf',
  green: '#2f9e6a',
  lime: '#8fce3a',
  yellow: '#f2c94c',
  gold: '#e6b23c',
  orange: '#e8873a',
  purple: '#8b5cf6',
  violet: '#7c5cf6',
  pink: '#e56b9a',
  magenta: '#d55ad1',
  white: '#f2f6fa',
  silver: '#b9c4d0',
  grey: '#8a97a6',
  gray: '#8a97a6',
  black: '#151b23',
  brown: '#9a6b45',
};

function cssColor(value: string | undefined, fallback: string): string {
  const text = (value ?? '').trim();
  if (!text) return fallback;
  return NAMED_COLORS[text.toLowerCase()] ?? text;
}

interface Style {
  color?: string;
  metalness?: number;
  roughness?: number;
  emissive?: string;
  emissiveIntensity?: number;
  opacity?: number;
  rot?: Vec3;
  label?: string;
  spin?: Vec3;
}

function part(
  id: string,
  type: SceneShape,
  position: Vec3,
  scale: Vec3,
  style: Style = {},
): SceneObject {
  return {
    id,
    type,
    label: style.label,
    color: style.color,
    position,
    rotation: style.rot ?? [0, 0, 0],
    scale,
    metalness: style.metalness ?? 0.82,
    roughness: style.roughness ?? 0.3,
    emissive: style.emissive ?? '#0a0d12',
    emissiveIntensity: style.emissiveIntensity ?? 0.08,
    opacity: style.opacity ?? 1,
    spin: style.spin,
  };
}

function pedestal(glow: string, radius = 1.5): SceneObject[] {
  return [
    part('pedestal', 'cylinder', [0, 0.05, 0], [radius, 0.035, radius], {
      color: '#0d131b',
      metalness: 0.7,
      roughness: 0.45,
      label: 'Pedestal',
    }),
    part('holo-ring', 'torus', [0, 0.12, 0], [radius * 0.94, radius * 0.94, radius * 0.94], {
      color: glow,
      emissive: glow,
      emissiveIntensity: 1.4,
      opacity: 0.65,
      metalness: 0.2,
      roughness: 0.2,
      rot: [-Math.PI / 2, 0, 0],
      label: 'Holo ring',
    }),
  ];
}

/* ------------------------------------------------------------------ */
/* armoured figure (Iron Man + generic humanoid)                       */
/* ------------------------------------------------------------------ */

interface FigurePalette {
  primary: string;
  primaryDark: string;
  accent: string;
  accentDark: string;
  joint: string;
  under: string;
  glow: string;
  eye: string;
}

const IRON_PALETTE: FigurePalette = {
  primary: '#c1132b',
  primaryDark: '#7c0b1b',
  accent: '#e6b23c',
  accentDark: '#a97a22',
  joint: '#4b525b',
  under: '#20262e',
  glow: '#a8f2ff',
  eye: '#fff3c4',
};

const ROBOT_PALETTE: FigurePalette = {
  primary: '#9fb0c2',
  primaryDark: '#495563',
  accent: '#3a4654',
  accentDark: '#242c37',
  joint: '#697684',
  under: '#181e26',
  glow: '#6fe8ff',
  eye: '#bdf6ff',
};

function buildFigure(palette: FigurePalette, armour: boolean): SceneObject[] {
  const p = palette;
  const objects: SceneObject[] = [];
  const add = (object: SceneObject): void => {
    objects.push(object);
  };

  /* legs ------------------------------------------------------------ */
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? 'l' : 'r';
    const x = 0.3 * side;
    add(
      part(`boot-${tag}`, 'box', [x, 0.19, 0.12], [0.3, 0.18, 0.46], {
        color: p.primaryDark,
        label: 'Boot',
      }),
    );
    add(
      part(`toe-${tag}`, 'box', [x, 0.13, 0.44], [0.27, 0.1, 0.22], {
        color: p.accent,
        label: armour ? 'Gold toe' : 'Toe',
      }),
    );
    add(
      part(`shin-${tag}`, 'capsule', [x, 0.86, 0.02], [0.3, 0.42, 0.3], {
        color: p.primary,
        label: 'Shin',
      }),
    );
    add(
      part(`shin-stripe-${tag}`, 'box', [x, 0.9, 0.21], [0.1, 0.34, 0.05], {
        color: p.accent,
        metalness: armour ? 0.9 : 0.6,
        label: armour ? 'Gold shin' : 'Shin panel',
      }),
    );
    add(
      part(`knee-${tag}`, 'sphere', [x, 1.38, 0.03], [0.2, 0.2, 0.2], {
        color: p.accentDark,
        label: 'Knee',
      }),
    );
    add(
      part(`thigh-${tag}`, 'capsule', [x + 0.01 * side, 1.86, 0], [0.36, 0.42, 0.36], {
        color: p.primary,
        label: 'Thigh',
      }),
    );
    add(
      part(`hip-plate-${tag}`, 'box', [0.49 * side, 2.36, 0], [0.26, 0.22, 0.4], {
        color: p.primary,
        rot: [0, 0, side * 0.1],
        label: 'Hip plate',
      }),
    );
  }

  /* pelvis and torso ------------------------------------------------ */
  add(
    part('pelvis', 'box', [0, 2.41, 0], [0.58, 0.26, 0.38], {
      color: p.primaryDark,
      label: 'Pelvis',
    }),
  );
  add(
    part('codpiece', 'box', [0, 2.34, 0.2], [0.18, 0.2, 0.12], {
      color: p.accent,
      label: armour ? 'Gold plate' : 'Plate',
    }),
  );
  add(
    part('abdomen', 'box', [0, 2.67, 0.02], [0.44, 0.28, 0.34], {
      color: p.under,
      metalness: 0.6,
      roughness: 0.5,
      label: 'Abdomen',
    }),
  );
  for (let i = 0; i < 3; i++) {
    add(
      part(`ab-plate-${i + 1}`, 'box', [0, 2.76 - i * 0.09, 0.2], [0.38, 0.05, 0.06], {
        color: p.accent,
        metalness: 0.9,
        label: armour ? 'Gold abdomen' : 'Ab plate',
      }),
    );
  }
  add(
    part('chest', 'box', [0, 3.04, 0], [0.76, 0.46, 0.44], {
      color: p.primary,
      label: 'Chest',
    }),
  );
  for (const side of [-1, 1] as const) {
    add(
      part(`pectoral-${side < 0 ? 'l' : 'r'}`, 'box', [0.25 * side, 3.12, 0.26], [0.24, 0.2, 0.1], {
        color: p.accent,
        rot: [0, side * 0.16, 0],
        label: armour ? 'Gold pectoral' : 'Chest plate',
      }),
    );
  }
  add(
    part('collar', 'cylinder', [0, 3.34, 0], [0.26, 0.055, 0.26], {
      color: p.accentDark,
      label: 'Collar',
    }),
  );
  add(
    part('neck', 'cylinder', [0, 3.38, 0], [0.13, 0.12, 0.13], {
      color: p.under,
      metalness: 0.5,
      label: 'Neck',
    }),
  );
  add(
    part('back', 'box', [0, 3.05, -0.25], [0.52, 0.42, 0.14], {
      color: p.primaryDark,
      label: 'Back',
    }),
  );
  add(
    part('spine', 'box', [0, 3.02, -0.34], [0.08, 0.4, 0.05], {
      color: p.accent,
      label: armour ? 'Gold spine' : 'Spine',
    }),
  );

  /* arc reactor ----------------------------------------------------- */
  if (armour) {
    add(
      part('reactor-housing', 'cylinder', [0, 3.04, 0.32], [0.18, 0.02, 0.18], {
        color: p.under,
        metalness: 0.9,
        rot: [Math.PI / 2, 0, 0],
        label: 'Reactor housing',
      }),
    );
    add(
      part('reactor-ring', 'torus', [0, 3.04, 0.34], [0.12, 0.12, 0.12], {
        color: p.glow,
        emissive: p.glow,
        emissiveIntensity: 2.1,
        metalness: 0.1,
        label: 'Arc reactor',
      }),
    );
    add(
      part('reactor-core', 'sphere', [0, 3.04, 0.36], [0.075, 0.075, 0.075], {
        color: '#ffffff',
        emissive: '#e8feff',
        emissiveIntensity: 2.6,
        metalness: 0.1,
        label: 'Reactor core',
      }),
    );
  } else {
    add(
      part('chest-light', 'sphere', [0, 3.05, 0.3], [0.11, 0.11, 0.05], {
        color: p.glow,
        emissive: p.glow,
        emissiveIntensity: 1.8,
        metalness: 0.1,
        label: 'Chest light',
      }),
    );
  }

  /* shoulders and arms --------------------------------------------- */
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? 'l' : 'r';
    add(
      part(`shoulder-${tag}`, 'sphere', [0.63 * side, 3.14, 0], [0.25, 0.22, 0.25], {
        color: p.primary,
        label: 'Shoulder',
      }),
    );
    add(
      part(`pauldron-${tag}`, 'box', [0.73 * side, 3.16, 0], [0.2, 0.18, 0.36], {
        color: p.primaryDark,
        rot: [0, 0, side * 0.08],
        label: armour ? 'Pauldron' : 'Shoulder pad',
      }),
    );
    add(
      part(`shoulder-trim-${tag}`, 'box', [0.79 * side, 3.25, 0], [0.08, 0.045, 0.32], {
        color: p.accent,
        label: armour ? 'Gold trim' : 'Trim',
      }),
    );
    add(
      part(`upper-arm-${tag}`, 'capsule', [0.71 * side, 2.83, 0], [0.21, 0.33, 0.21], {
        color: p.primary,
        label: 'Upper arm',
      }),
    );
    add(
      part(`elbow-${tag}`, 'sphere', [0.73 * side, 2.44, 0], [0.16, 0.16, 0.16], {
        color: p.accentDark,
        label: 'Elbow',
      }),
    );
    add(
      part(`forearm-${tag}`, 'capsule', [0.74 * side, 2.1, 0.03], [0.2, 0.31, 0.2], {
        color: p.primary,
        label: 'Forearm',
      }),
    );
    add(
      part(`forearm-band-${tag}`, 'box', [0.74 * side, 2.24, 0.03], [0.22, 0.06, 0.22], {
        color: p.accent,
        label: armour ? 'Gold band' : 'Band',
      }),
    );
    add(
      part(`gauntlet-${tag}`, 'box', [0.75 * side, 1.79, 0.04], [0.2, 0.26, 0.22], {
        color: p.accent,
        label: armour ? 'Gauntlet' : 'Glove',
      }),
    );
    add(
      part(`hand-${tag}`, 'box', [0.75 * side, 1.58, 0.06], [0.16, 0.18, 0.2], {
        color: p.under,
        metalness: 0.4,
        label: 'Hand',
      }),
    );
    add(
      part(`repulsor-${tag}`, 'cylinder', [0.75 * side, 1.5, 0.17], [0.055, 0.02, 0.055], {
        color: p.glow,
        emissive: p.glow,
        emissiveIntensity: 2.2,
        metalness: 0.1,
        rot: [Math.PI / 2, 0, 0],
        label: armour ? 'Repulsor' : 'Palm light',
      }),
    );
    // Back thrusters on the armour.
    if (armour) {
      add(
        part(`thruster-${tag}`, 'cylinder', [0.23 * side, 3.24, -0.33], [0.1, 0.08, 0.1], {
          color: p.joint,
          rot: [0.35, 0, 0],
          label: 'Thruster',
        }),
      );
      add(
        part(`thruster-glow-${tag}`, 'sphere', [0.23 * side, 3.18, -0.4], [0.06, 0.06, 0.05], {
          color: p.glow,
          emissive: p.glow,
          emissiveIntensity: 1.6,
          metalness: 0.1,
          label: 'Thruster glow',
        }),
      );
    }
  }

  /* head ------------------------------------------------------------ */
  if (armour) {
    add(
      part('helmet', 'sphere', [0, 3.69, 0.02], [0.29, 0.33, 0.3], {
        color: p.primary,
        label: 'Helmet',
      }),
    );
    add(
      part('faceplate', 'box', [0, 3.7, 0.24], [0.255, 0.28, 0.1], {
        color: p.accent,
        rot: [-0.04, 0, 0],
        label: 'Gold faceplate',
      }),
    );
    add(
      part('jaw', 'box', [0, 3.57, 0.23], [0.2, 0.1, 0.12], {
        color: p.accentDark,
        label: 'Jaw',
      }),
    );
    add(
      part('brow', 'box', [0, 3.8, 0.23], [0.27, 0.05, 0.08], {
        color: p.accent,
        label: 'Brow',
      }),
    );
    for (const side of [-1, 1] as const) {
      const tag = side < 0 ? 'l' : 'r';
      add(
        part(`cheek-${tag}`, 'box', [0.18 * side, 3.68, 0.19], [0.07, 0.15, 0.1], {
          color: p.primaryDark,
          label: 'Cheek',
        }),
      );
      add(
        part(`eye-${tag}`, 'box', [0.095 * side, 3.73, 0.305], [0.085, 0.028, 0.03], {
          color: p.eye,
          emissive: p.eye,
          emissiveIntensity: 2.4,
          metalness: 0.1,
          label: 'Eye',
        }),
      );
      add(
        part(`ear-${tag}`, 'cylinder', [0.29 * side, 3.69, 0.02], [0.06, 0.05, 0.06], {
          color: p.accentDark,
          rot: [0, 0, Math.PI / 2],
          label: 'Ear',
        }),
      );
    }
    add(
      part('crest', 'box', [0, 3.9, 0.12], [0.06, 0.12, 0.16], {
        color: p.primaryDark,
        label: 'Crest',
      }),
    );
  } else {
    add(
      part('head', 'box', [0, 3.7, 0.02], [0.28, 0.28, 0.26], {
        color: p.primary,
        label: 'Head',
      }),
    );
    add(
      part('visor', 'box', [0, 3.72, 0.22], [0.22, 0.055, 0.04], {
        color: p.glow,
        emissive: p.glow,
        emissiveIntensity: 2.2,
        metalness: 0.1,
        label: 'Visor',
      }),
    );
    add(
      part('antenna', 'cylinder', [0, 3.96, -0.02], [0.02, 0.16, 0.02], {
        color: p.accent,
        label: 'Antenna',
      }),
    );
    add(
      part('antenna-tip', 'sphere', [0, 4.08, -0.02], [0.035, 0.035, 0.035], {
        color: p.glow,
        emissive: p.glow,
        emissiveIntensity: 2,
        metalness: 0.1,
        label: 'Antenna light',
      }),
    );
  }

  return objects;
}

function buildIronMan(primary?: string): SceneDocument {
  const palette: FigurePalette = {
    ...IRON_PALETTE,
    primary: cssColor(primary, IRON_PALETTE.primary),
  };
  return {
    version: 1,
    name: 'Iron Man armour',
    description: 'Procedural red-and-gold powered armour with an arc reactor.',
    background: '#050a12',
    objects: [...pedestal(palette.glow, 1.45), ...buildFigure(palette, true)],
    camera: { position: [3.6, 3.5, 5.6], target: [0, 2.05, 0] },
    autoRotate: true,
  };
}

function buildHumanoid(primary?: string): SceneDocument {
  const palette: FigurePalette = {
    ...ROBOT_PALETTE,
    primary: cssColor(primary, ROBOT_PALETTE.primary),
  };
  return {
    version: 1,
    name: 'Humanoid robot',
    description: 'A jointed humanoid figure with a glowing visor.',
    background: '#050a12',
    objects: [...pedestal(palette.glow, 1.35), ...buildFigure(palette, false)],
    camera: { position: [3.6, 3.5, 5.6], target: [0, 2.05, 0] },
    autoRotate: true,
  };
}

/* ------------------------------------------------------------------ */
/* vehicles and props                                                  */
/* ------------------------------------------------------------------ */

function buildCar(primary?: string): SceneDocument {
  const body = cssColor(primary, '#c1132b');
  const glass = '#0d1a26';
  const objects: SceneObject[] = [
    part('car-body', 'box', [0, 0.58, 0], [0.92, 0.26, 1.9], { color: body, metalness: 0.95, roughness: 0.18, label: 'Body' }),
    part('car-hood', 'box', [0, 0.74, 1.05], [0.84, 0.1, 0.6], { color: body, metalness: 0.95, roughness: 0.18, label: 'Hood' }),
    part('car-cabin', 'box', [0, 0.9, -0.15], [0.76, 0.3, 0.86], { color: glass, metalness: 0.2, roughness: 0.08, opacity: 0.72, label: 'Cabin' }),
    part('car-roof', 'box', [0, 1.08, -0.2], [0.7, 0.06, 0.66], { color: body, metalness: 0.95, roughness: 0.18, label: 'Roof' }),
    part('car-spoiler', 'box', [0, 0.98, -1.78], [0.78, 0.05, 0.16], { color: '#151b23', label: 'Spoiler' }),
    part('car-front-bumper', 'box', [0, 0.42, 1.92], [0.86, 0.12, 0.1], { color: '#151b23', label: 'Front bumper' }),
    part('car-rear-bumper', 'box', [0, 0.42, -1.94], [0.86, 0.12, 0.1], { color: '#151b23', label: 'Rear bumper' }),
    part('car-grille', 'box', [0, 0.55, 1.98], [0.46, 0.12, 0.04], { color: '#0a0f15', metalness: 0.6, label: 'Grille' }),
  ];
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? 'l' : 'r';
    for (const end of [-1, 1] as const) {
      const axle = end < 0 ? 'rear' : 'front';
      objects.push(
        part(`wheel-${axle}-${tag}`, 'cylinder', [0.94 * side, 0.36, 0.98 * end], [0.3, 0.14, 0.3], {
          color: '#10151c',
          metalness: 0.4,
          roughness: 0.7,
          rot: [0, 0, Math.PI / 2],
          label: 'Wheel',
        }),
        part(`rim-${axle}-${tag}`, 'cylinder', [0.99 * side, 0.36, 0.98 * end], [0.16, 0.15, 0.16], {
          color: '#cbd5e1',
          metalness: 1,
          roughness: 0.18,
          rot: [0, 0, Math.PI / 2],
          label: 'Rim',
        }),
      );
    }
    objects.push(
      part(`headlight-${tag}`, 'sphere', [0.5 * side, 0.62, 1.93], [0.14, 0.07, 0.05], {
        color: '#f6fbff',
        emissive: '#eaf7ff',
        emissiveIntensity: 2.1,
        label: 'Headlight',
      }),
      part(`taillight-${tag}`, 'sphere', [0.5 * side, 0.66, -1.95], [0.13, 0.06, 0.05], {
        color: '#ff4040',
        emissive: '#ff2a2a',
        emissiveIntensity: 2,
        label: 'Taillight',
      }),
      part(`mirror-${tag}`, 'box', [0.86 * side, 0.95, 0.5], [0.1, 0.06, 0.14], {
        color: body,
        label: 'Mirror',
      }),
    );
  }
  return {
    version: 1,
    name: 'Sports car',
    description: 'A low-slung sports car with wheels and lit lamps.',
    background: '#050a12',
    objects,
    autoRotate: true,
  };
}

function buildSpaceship(): SceneDocument {
  const hull = '#aebccb';
  const dark = '#2a3440';
  const objects: SceneObject[] = [
    part('hull', 'capsule', [0, 0, 0], [0.5, 0.9, 0.5], {
      color: hull,
      rot: [Math.PI / 2, 0, 0],
      metalness: 0.9,
      roughness: 0.22,
      label: 'Hull',
    }),
    part('cockpit', 'sphere', [0, 0.24, 0.85], [0.32, 0.22, 0.42], {
      color: '#12314a',
      metalness: 0.3,
      roughness: 0.05,
      opacity: 0.7,
      label: 'Cockpit',
    }),
    part('nose', 'cone', [0, 0, 1.62], [0.34, 0.32, 0.34], {
      color: hull,
      rot: [Math.PI / 2, 0, 0],
      label: 'Nose',
    }),
    part('spine', 'box', [0, 0.26, -0.25], [0.2, 0.12, 1.5], { color: dark, label: 'Spine' }),
  ];
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? 'l' : 'r';
    objects.push(
      part(`wing-${tag}`, 'box', [1.05 * side, -0.02, -0.28], [1.05, 0.07, 0.55], {
        color: hull,
        rot: [0, 0, side * -0.1],
        metalness: 0.9,
        roughness: 0.24,
        label: 'Wing',
      }),
      part(`wing-stripe-${tag}`, 'box', [1.15 * side, 0.04, -0.28], [0.62, 0.03, 0.16], {
        color: '#c1132b',
        label: 'Wing stripe',
      }),
      part(`wingtip-${tag}`, 'box', [1.62 * side, 0.02, -0.28], [0.08, 0.14, 0.5], {
        color: dark,
        label: 'Wingtip',
      }),
      part(`engine-${tag}`, 'cylinder', [0.52 * side, 0, -0.95], [0.18, 0.34, 0.18], {
        color: dark,
        rot: [Math.PI / 2, 0, 0],
        metalness: 0.8,
        label: 'Engine',
      }),
      part(`exhaust-${tag}`, 'cylinder', [0.52 * side, 0, -1.16], [0.13, 0.06, 0.13], {
        color: '#7ef0ff',
        emissive: '#6fe8ff',
        emissiveIntensity: 2.4,
        rot: [Math.PI / 2, 0, 0],
        metalness: 0.1,
        label: 'Exhaust',
      }),
      part(`gun-${tag}`, 'cylinder', [0.9 * side, -0.08, 0.72], [0.04, 0.3, 0.04], {
        color: dark,
        rot: [Math.PI / 2, 0, 0],
        label: 'Cannon',
      }),
    );
  }
  objects.push(
    part('tail-fin', 'box', [0, 0.42, -0.85], [0.06, 0.5, 0.42], { color: '#c1132b', label: 'Tail fin' }),
    part('canopy-frame', 'torus', [0, 0.2, 0.72], [0.3, 0.3, 0.3], {
      color: dark,
      rot: [Math.PI / 2, 0, 0],
      opacity: 0.8,
      label: 'Canopy frame',
    }),
  );
  return {
    version: 1,
    name: 'Starfighter',
    description: 'A winged starfighter with lit engines.',
    background: '#050a12',
    objects,
    camera: { position: [4.4, 2.6, 5.4], target: [0, 0, 0] },
    autoRotate: true,
  };
}

function buildSword(primary?: string): SceneDocument {
  const steel = cssColor(primary, '#cdd8e4');
  const gold = '#d5a63c';
  return {
    version: 1,
    name: 'Energy sword',
    description: 'A long blade with a guard, grip and glowing edge.',
    background: '#050a12',
    objects: [
      part('blade', 'box', [0, 2.05, 0], [0.11, 1.32, 0.035], {
        color: steel,
        metalness: 1,
        roughness: 0.12,
        emissive: '#6fd7ff',
        emissiveIntensity: 0.35,
        label: 'Blade',
      }),
      part('blade-core', 'box', [0, 2.05, 0.03], [0.025, 1.24, 0.02], {
        color: '#d8fbff',
        emissive: '#9df1ff',
        emissiveIntensity: 1.6,
        metalness: 0.1,
        label: 'Energy edge',
      }),
      part('tip', 'cone', [0, 3.55, 0], [0.075, 0.16, 0.025], {
        color: steel,
        metalness: 1,
        roughness: 0.12,
        label: 'Tip',
      }),
      part('guard', 'box', [0, 0.82, 0], [0.5, 0.07, 0.11], {
        color: gold,
        metalness: 0.95,
        roughness: 0.24,
        label: 'Guard',
      }),
      part('grip', 'cylinder', [0, 0.55, 0], [0.08, 0.19, 0.08], {
        color: '#2a1c17',
        metalness: 0.3,
        roughness: 0.7,
        label: 'Grip',
      }),
      part('pommel', 'sphere', [0, 0.27, 0], [0.09, 0.09, 0.09], {
        color: gold,
        metalness: 0.95,
        roughness: 0.24,
        label: 'Pommel',
      }),
      part('guard-gem', 'sphere', [0, 0.84, 0.06], [0.055, 0.055, 0.03], {
        color: '#6fe8ff',
        emissive: '#6fe8ff',
        emissiveIntensity: 2.2,
        metalness: 0.1,
        label: 'Gem',
      }),
    ],
    camera: { position: [2.6, 1.9, 4.2], target: [0, 1.7, 0] },
    autoRotate: true,
  };
}

function buildHouse(): SceneDocument {
  const wall = '#c9a97e';
  const roof = '#8c3a32';
  const wood = '#6e4a2f';
  const glow = '#ffd98a';
  return {
    version: 1,
    name: 'House',
    description: 'A small house with a roof, door, windows and chimney.',
    background: '#050a12',
    objects: [
      part('walls', 'box', [0, 0.95, 0], [1.55, 0.92, 1.25], { color: wall, metalness: 0.1, roughness: 0.8, label: 'Walls' }),
      part('roof', 'cone', [0, 1.85, 0], [1.45, 0.52, 1.15], { color: roof, metalness: 0.2, roughness: 0.65, label: 'Roof' }),
      part('door', 'box', [0, 0.58, 0.66], [0.3, 0.5, 0.06], { color: wood, metalness: 0.1, roughness: 0.7, label: 'Door' }),
      part('door-handle', 'sphere', [0.12, 0.58, 0.71], [0.035, 0.035, 0.025], { color: '#e6b23c', label: 'Handle' }),
      part('chimney', 'box', [0.5, 1.85, -0.28], [0.2, 0.5, 0.2], { color: '#7a4636', metalness: 0.1, roughness: 0.8, label: 'Chimney' }),
      part('step', 'box', [0, 0.16, 0.82], [0.46, 0.1, 0.24], { color: '#8a8f96', metalness: 0.1, roughness: 0.8, label: 'Step' }),
      part('window-l', 'box', [-0.55, 1.12, 0.64], [0.26, 0.26, 0.04], {
        color: glow,
        emissive: '#ffcf7a',
        emissiveIntensity: 1.5,
        metalness: 0.1,
        label: 'Window',
      }),
      part('window-r', 'box', [0.55, 1.12, 0.64], [0.26, 0.26, 0.04], {
        color: glow,
        emissive: '#ffcf7a',
        emissiveIntensity: 1.5,
        metalness: 0.1,
        label: 'Window',
      }),
      part('window-frame-l', 'box', [-0.55, 1.12, 0.665], [0.04, 0.26, 0.015], { color: wood, label: 'Frame' }),
      part('window-frame-r', 'box', [0.55, 1.12, 0.665], [0.04, 0.26, 0.015], { color: wood, label: 'Frame' }),
      part('ground', 'cylinder', [0, 0.01, 0], [1.9, 0.02, 1.9], { color: '#0e1a14', metalness: 0.1, roughness: 0.9, label: 'Ground' }),
    ],
    autoRotate: true,
  };
}

function buildTree(): SceneDocument {
  const trunk = '#6b4a2f';
  return {
    version: 1,
    name: 'Tree',
    description: 'A trunk with layered foliage.',
    background: '#050a12',
    objects: [
      part('trunk', 'cylinder', [0, 1.15, 0], [0.18, 0.82, 0.18], { color: trunk, metalness: 0.1, roughness: 0.85, label: 'Trunk' }),
      part('branch-l', 'cylinder', [-0.28, 1.78, 0], [0.07, 0.32, 0.07], {
        color: trunk,
        rot: [0, 0, 0.7],
        metalness: 0.1,
        roughness: 0.85,
        label: 'Branch',
      }),
      part('branch-r', 'cylinder', [0.3, 1.88, 0.05], [0.06, 0.3, 0.06], {
        color: trunk,
        rot: [0, 0, -0.65],
        metalness: 0.1,
        roughness: 0.85,
        label: 'Branch',
      }),
      part('foliage-low', 'icosahedron', [0, 2.22, 0], [0.62, 0.44, 0.62], { color: '#2f9e6a', metalness: 0.1, roughness: 0.8, label: 'Foliage' }),
      part('foliage-mid', 'icosahedron', [-0.32, 2.5, 0.18], [0.46, 0.36, 0.46], { color: '#3cb878', metalness: 0.1, roughness: 0.8, label: 'Foliage' }),
      part('foliage-mid-2', 'icosahedron', [0.34, 2.46, -0.16], [0.42, 0.34, 0.42], { color: '#2f9e6a', metalness: 0.1, roughness: 0.8, label: 'Foliage' }),
      part('foliage-top', 'icosahedron', [0, 2.82, 0], [0.34, 0.3, 0.34], { color: '#4ecf8c', metalness: 0.1, roughness: 0.8, label: 'Foliage' }),
      part('ground', 'cylinder', [0, 0.01, 0], [1.1, 0.02, 1.1], { color: '#0e1a14', metalness: 0.1, roughness: 0.9, label: 'Ground' }),
    ],
    autoRotate: true,
  };
}

function buildChair(): SceneDocument {
  const wood = '#a9744f';
  const cushion = '#3b4756';
  const objects: SceneObject[] = [
    part('seat', 'box', [0, 0.98, 0], [0.6, 0.09, 0.58], { color: cushion, metalness: 0.1, roughness: 0.7, label: 'Seat' }),
    part('back', 'box', [0, 1.38, -0.27], [0.6, 0.62, 0.09], { color: cushion, metalness: 0.1, roughness: 0.7, label: 'Backrest' }),
    part('back-frame', 'box', [0, 1.68, -0.28], [0.62, 0.06, 0.11], { color: wood, metalness: 0.2, roughness: 0.6, label: 'Frame' }),
  ];
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      objects.push(
        part(`leg-${sx < 0 ? 'l' : 'r'}-${sz < 0 ? 'b' : 'f'}`, 'box', [0.24 * sx, 0.5, 0.23 * sz], [0.08, 0.48, 0.08], {
          color: wood,
          metalness: 0.2,
          roughness: 0.65,
          label: 'Leg',
        }),
      );
    }
  }
  return {
    version: 1,
    name: 'Chair',
    description: 'A four-legged chair with a backrest.',
    background: '#050a12',
    objects,
    autoRotate: true,
  };
}

function buildTable(): SceneDocument {
  const wood = '#8a5a38';
  const objects: SceneObject[] = [
    part('top', 'box', [0, 1.15, 0], [1.25, 0.09, 0.75], {
      color: wood,
      metalness: 0.1,
      roughness: 0.6,
      label: 'Tabletop',
    }),
  ];
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      objects.push(
        part(`table-leg-${sx < 0 ? 'l' : 'r'}-${sz < 0 ? 'b' : 'f'}`, 'box', [0.5 * sx, 0.55, 0.28 * sz], [0.09, 0.55, 0.09], {
          color: wood,
          metalness: 0.1,
          roughness: 0.65,
          label: 'Leg',
        }),
      );
    }
  }
  return {
    version: 1,
    name: 'Table',
    description: 'A four-legged table.',
    background: '#050a12',
    objects,
    autoRotate: true,
  };
}

function buildDrone(): SceneDocument {
  const shell = '#2b3440';
  const accent = '#38d3ff';
  const objects: SceneObject[] = [
    part('drone-body', 'sphere', [0, 1.5, 0], [0.32, 0.16, 0.32], { color: shell, metalness: 0.8, roughness: 0.3, label: 'Body' }),
    part('drone-eye', 'sphere', [0, 1.46, 0.28], [0.1, 0.08, 0.06], {
      color: accent,
      emissive: accent,
      emissiveIntensity: 2.2,
      metalness: 0.1,
      label: 'Camera eye',
    }),
    part('drone-battery', 'box', [0, 1.62, -0.02], [0.22, 0.08, 0.22], { color: '#151b23', label: 'Battery' }),
  ];
  const corners: Array<[number, number, string]> = [
    [-1, -1, 'fl'],
    [1, -1, 'fr'],
    [-1, 1, 'bl'],
    [1, 1, 'br'],
  ];
  for (const [sx, sz, tag] of corners) {
    objects.push(
      part(`arm-${tag}`, 'box', [0.4 * sx, 1.5, 0.4 * sz], [0.34, 0.05, 0.06], {
        color: shell,
        rot: [0, Math.atan2(sz, sx), 0],
        label: 'Arm',
      }),
      part(`motor-${tag}`, 'cylinder', [0.62 * sx, 1.52, 0.62 * sz], [0.1, 0.05, 0.1], {
        color: '#3a4654',
        label: 'Motor',
      }),
      part(`rotor-${tag}`, 'torus', [0.62 * sx, 1.57, 0.62 * sz], [0.24, 0.24, 0.24], {
        color: '#9fb0c2',
        emissive: accent,
        emissiveIntensity: 0.25,
        metalness: 0.7,
        rot: [-Math.PI / 2, 0, 0],
        spin: [0, 6, 0],
        label: 'Rotor',
      }),
      part(`skid-${tag}`, 'box', [0.4 * sx, 1.34, 0.4 * sz], [0.04, 0.14, 0.04], {
        color: '#151b23',
        label: 'Landing skid',
      }),
    );
  }
  return {
    version: 1,
    name: 'Drone',
    description: 'A quadcopter with four rotors and a camera eye.',
    background: '#050a12',
    objects,
    camera: { position: [3.2, 3.0, 3.6], target: [0, 1.42, 0] },
    autoRotate: true,
  };
}

/* ------------------------------------------------------------------ */
/* entry point                                                         */
/* ------------------------------------------------------------------ */

export interface BuildModelOptions {
  /** Optional CSS colour (or plain colour name) for the primary panels. */
  primary?: string;
  /** Optional override for the scene title. */
  name?: string;
}

export function buildModel(id: string, options: BuildModelOptions = {}): SceneDocument | null {
  let doc: SceneDocument;
  switch (id) {
    case 'ironman':
      doc = buildIronMan(options.primary);
      break;
    case 'humanoid':
      doc = buildHumanoid(options.primary);
      break;
    case 'car':
      doc = buildCar(options.primary);
      break;
    case 'spaceship':
      doc = buildSpaceship();
      break;
    case 'sword':
      doc = buildSword(options.primary);
      break;
    case 'house':
      doc = buildHouse();
      break;
    case 'tree':
      doc = buildTree();
      break;
    case 'chair':
      doc = buildChair();
      break;
    case 'table':
      doc = buildTable();
      break;
    case 'drone':
      doc = buildDrone();
      break;
    default:
      return null;
  }
  if (options.name?.trim()) doc.name = options.name.trim().slice(0, 60);
  return doc;
}
