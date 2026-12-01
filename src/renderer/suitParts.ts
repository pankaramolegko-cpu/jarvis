import * as THREE from 'three';
import type { SuitFocus } from '../shared/types';

/**
 * "Show me the hands" support for the imported armour.
 *
 * The Iron Man FBX is a mixamo-rigged mesh split by *material* (red, gold,
 * silver, lights, glass), not by body part — so there is no "hands" object to
 * hide. Every vertex is skinned to bones whose names do describe the body,
 * though, so we bake a `suitPart` attribute (which section owns each vertex)
 * and let a small shader fade out everything the user did not ask for. The
 * geometry itself is never split or duplicated, so isolating a section is a
 * single uniform change: instant, and no extra memory.
 */

const PART = {
  other: 0,
  hips: 1,
  spine: 2,
  head: 3,
  upperArm: 4,
  lowerArm: 5,
  hand: 6,
  upperLeg: 7,
  lowerLeg: 8,
  foot: 9,
} as const;

type PartId = (typeof PART)[keyof typeof PART];

/** Map a mixamo bone name to the body section it drives. */
function partForBone(name: string): PartId {
  const bone = name.toLowerCase().replace(/^mixamorig/, '');
  if (bone.includes('hand')) return PART.hand;
  if (bone.includes('forearm')) return PART.lowerArm;
  if (bone.includes('arm') || bone.includes('shoulder')) return PART.upperArm;
  if (bone.includes('upleg')) return PART.upperLeg;
  if (bone.includes('leg')) return PART.lowerLeg;
  if (bone.includes('foot') || bone.includes('toe')) return PART.foot;
  if (bone.includes('head') || bone.includes('neck')) return PART.head;
  if (bone.includes('spine')) return PART.spine;
  if (bone.includes('hip') || bone.includes('pelvis')) return PART.hips;
  return PART.other;
}

const bit = (part: PartId): number => 2 ** part;

/** -1 means "no isolation"; otherwise a bit mask of the sections to keep. */
const FOCUS_MASK: Record<SuitFocus, number> = {
  full: -1,
  head: bit(PART.head),
  torso: bit(PART.hips) | bit(PART.spine),
  pelvis: bit(PART.hips),
  arms: bit(PART.upperArm) | bit(PART.lowerArm) | bit(PART.hand),
  hands: bit(PART.hand),
  legs: bit(PART.upperLeg) | bit(PART.lowerLeg) | bit(PART.foot),
  feet: bit(PART.foot),
};

export const SUIT_FOCUS_LABEL: Record<SuitFocus, string> = {
  full: 'whole suit',
  head: 'helmet',
  torso: 'torso',
  pelvis: 'hips',
  arms: 'arms',
  hands: 'hands',
  legs: 'legs',
  feet: 'boots',
};

/**
 * Read a body section out of a spoken command. Returns null when the sentence
 * is not about isolating part of a model, so the request can go to the AI.
 */
export function parseSuitFocus(text: string): SuitFocus | null {
  const cleaned = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const words = cleaned.trim().split(/\s+/).filter(Boolean);

  // "Put the suit back together" / "show everything again".
  const reset =
    /\b(whole|entire|full|complete)\s+(suit|armou?r|body|model|figure)\b/.test(cleaned) ||
    /\b(full|whole|entire)\s+(body|view)\b/.test(cleaned) ||
    /\b(show|see|give|bring)\s+(me\s+)?(everything|all of it|the whole thing|it all)\b/.test(cleaned) ||
    /\b(unfocus|de ?isolate|de ?ghost)\b/.test(cleaned) ||
    /\b(clear|reset|remove|stop|end|cancel|exit)\s+(the\s+)?(focus|isolation|highlight|section|ghost)\b/.test(
      cleaned,
    );
  if (reset) return 'full';

  const intent =
    /\b(show|see|display|isolate|focus|zoom|look|reveal|highlight|view|inspect|transparent|ghost|x ?ray|only|just|alone|want)\b/.test(
      cleaned,
    ) || words.length <= 3;
  if (!intent) return null;

  // Supersets win: "arms and hands" is the arms, "legs and boots" the legs.
  if (/\b(arms?|shoulders?|biceps?)\b/.test(cleaned)) return 'arms';
  if (/\b(legs?|thighs?|knees?|shins?|calves)\b/.test(cleaned)) return 'legs';
  if (/\b(hands?|fingers?|palms?|gauntlets?|gloves?)\b/.test(cleaned)) return 'hands';
  if (/\b(head|helmet|helm|face|visor|mask)\b/.test(cleaned)) return 'head';
  if (/\b(torso|body|chest|trunk|abdomen|stomach|abs)\b/.test(cleaned)) return 'torso';
  if (/\b(pelvis|waist|hips?|belt)\b/.test(cleaned)) return 'pelvis';
  if (/\b(feet|foot|boots?)\b/.test(cleaned)) return 'feet';
  return null;
}

/** True when the sentence asks for a see-through rest of the suit. */
export function wantsGhostRest(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /\b(transparent|see[- ]?through|ghost(ed|ing)?|x ?ray|fade|translucent)\b/.test(t) &&
    /\b(rest|everything|anything|others?|the suit|armou?r|body)\b/.test(t)
  );
}

interface MaskUniforms {
  uFocusMask: { value: number };
  uGhostAlpha: { value: number };
}

interface MaskTarget {
  material: THREE.MeshStandardMaterial;
  uniforms: MaskUniforms;
  mesh: THREE.Mesh;
  transparent: boolean;
  depthWrite: boolean;
  castShadow: boolean;
}

/** Ghost strength for the faded sections of the suit. */
const GHOST_ALPHA = 0.16;

function assignPartAttribute(mesh: THREE.Mesh): boolean {
  const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
  if (!geometry) return false;
  if (geometry.getAttribute('suitPart')) return true;
  const index = geometry.getAttribute('skinIndex');
  const weight = geometry.getAttribute('skinWeight');
  const position = geometry.getAttribute('position');
  const skeleton = (mesh as THREE.SkinnedMesh).skeleton;
  if (!index || !weight || !position || !skeleton?.bones?.length) return false;
  if (index.itemSize < 1 || weight.itemSize < 1) return false;

  const boneParts = skeleton.bones.map((bone) => partForBone(bone.name));
  const count = position.count;
  const parts = new Float32Array(count);
  const slots = Math.min(4, index.itemSize, weight.itemSize);
  for (let i = 0; i < count; i++) {
    let bestWeight = -1;
    let bestSlot = 0;
    for (let slot = 0; slot < slots; slot++) {
      const value = weight.getComponent(i, slot);
      if (value > bestWeight) {
        bestWeight = value;
        bestSlot = slot;
      }
    }
    const bone = index.getComponent(i, bestSlot);
    parts[i] = boneParts[bone] ?? PART.other;
  }
  geometry.setAttribute('suitPart', new THREE.BufferAttribute(parts, 1));
  return true;
}

function patchMaterial(material: THREE.Material, uniforms: MaskUniforms): void {
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.uFocusMask = uniforms.uFocusMask;
    shader.uniforms.uGhostAlpha = uniforms.uGhostAlpha;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float suitPart;\nflat varying float vSuitPart;',
      )
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvSuitPart = suitPart;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uFocusMask;\nuniform float uGhostAlpha;\nflat varying float vSuitPart;',
      )
      .replace(
        '#include <clipping_planes_fragment>',
        [
          '#include <clipping_planes_fragment>',
          '\tfloat suitGhost = 0.0;',
          '\tif (uFocusMask >= 0.0) {',
          '\t\tfloat suitBit = exp2(vSuitPart);',
          '\t\tsuitGhost = 1.0 - mod(floor(uFocusMask / suitBit), 2.0);',
          '\t}',
        ].join('\n'),
      )
      .replace(
        '#include <dithering_fragment>',
        [
          '#include <dithering_fragment>',
          '\tif (suitGhost > 0.0) {',
          '\t\tgl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.36, 0.82, 0.98), suitGhost * 0.6);',
          '\t\tgl_FragColor.a *= mix(1.0, uGhostAlpha, suitGhost);',
          '\t}',
        ].join('\n'),
      );
  };
  // Shared key: every suit material compiles the same program once.
  material.customProgramCacheKey = () => 'jarvis-suit-focus';
  material.needsUpdate = true;
}

export class SuitMask {
  private targets: MaskTarget[] = [];
  private supported = false;
  private current: SuitFocus = 'full';

  constructor(private readonly root: THREE.Object3D) {}

  get available(): boolean {
    return this.supported;
  }

  get focus(): SuitFocus {
    return this.current;
  }

  /** Bake the part attribute and hook the shader. False for unrigged models. */
  prepare(): boolean {
    if (this.targets.length) return this.supported;
    const meshes: THREE.Mesh[] = [];
    this.root.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if ((mesh as unknown as { isMesh?: boolean }).isMesh) meshes.push(mesh);
    });
    if (!meshes.length) return false;
    if (!meshes.every((mesh) => assignPartAttribute(mesh))) return false;

    for (const mesh of meshes) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        if (!material) continue;
        const uniforms: MaskUniforms = {
          uFocusMask: { value: -1 },
          uGhostAlpha: { value: GHOST_ALPHA },
        };
        patchMaterial(material, uniforms);
        this.targets.push({
          material: material as THREE.MeshStandardMaterial,
          uniforms,
          mesh,
          transparent: material.transparent,
          depthWrite: material.depthWrite,
          castShadow: mesh.castShadow,
        });
      }
    }
    this.supported = this.targets.length > 0;
    return this.supported;
  }

  /** Keep one section solid; turn the rest of the armour into glass. */
  apply(focus: SuitFocus): void {
    this.current = focus;
    const mask = FOCUS_MASK[focus] ?? -1;
    const isolating = mask >= 0;
    for (const target of this.targets) {
      target.uniforms.uFocusMask.value = mask;
      target.material.transparent = isolating ? true : target.transparent;
      target.material.depthWrite = target.depthWrite;
      target.mesh.castShadow = isolating ? false : target.castShadow;
    }
  }
}
