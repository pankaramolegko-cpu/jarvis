export type AiMode = 'auto' | 'online' | 'offline';
export type ActivationMode = 'ptt' | 'auto';
export type TtsProvider = 'system' | 'edge' | 'pocket';
export type SttProvider = 'auto' | 'local' | 'cloud';

export interface AppEntry {
  id: string;
  name: string;
  source: 'startmenu' | 'uwp';
  target: string;
}

export interface OnlineConfig {
  baseUrl: string;
  model: string;
  keyHint: string;
}

export interface OfflineConfig {
  baseUrl: string;
  model: string;
}

export interface AiSettings {
  mode: AiMode;
  online: OnlineConfig;
  offline: OfflineConfig;
  temperature: number;
}

export interface HotkeySettings {
  talk: string;
  settings: string;
  conversation: string;
}

export interface VoiceSettings {
  activation: ActivationMode;
  silenceMs: number;
  sttProvider: SttProvider;
  tts: boolean;
  ttsProvider: TtsProvider;
  ttsVoice: string;
  ttsRate: number;
  autoListenOnStart: boolean;
  wakeWord: string;
  conversationIdleMs: number;
}

export interface SpeakerProfile {
  vector: number[];
  samples: number;
  createdAt: string;
  quality: number;
}

export interface SpeakerSettings {
  enabled: boolean;
  threshold: number;
  profile: SpeakerProfile | null;
}

export interface EdgeVoiceInfo {
  id: string;
  name: string;
  gender: string;
  locale: string;
  note?: string;
}

export interface Permissions {
  allowedAppIds: string[];
  allowSystemSettings: boolean;
  allowVolume: boolean;
  allowWeb: boolean;
  allowPower: boolean;
  allowNotes: boolean;
}

export type CloseAction = 'ask' | 'orb' | 'close';

export interface UiSettings {
  alwaysOnTop: boolean;
  launchAtLogin: boolean;
  fullscreen: boolean;
  hideOnBlur: boolean;
  compact: boolean;
  compactAuto: boolean;
  compactAnchor: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  compactSize: 'small' | 'medium' | 'large';
  closeAction: CloseAction;
}

/* ------------------------------------------------------------------ */
/* dashboard telemetry                                                 */
/* ------------------------------------------------------------------ */

export interface SystemStats {
  cpuPercent: number;
  cpuModel: string;
  cpuCores: number;
  memoryUsedGb: number;
  memoryTotalGb: number;
  memoryPercent: number;
  diskUsedGb: number;
  diskTotalGb: number;
  diskPercent: number;
  uptimeSec: number;
  systemUptimeSec: number;
  host: string;
  platform: string;
  arch: string;
  onBattery: boolean;
  idleSec: number;
  timestamp: number;
}

export interface WeatherInfo {
  ok: boolean;
  error?: string;
  tempC: number;
  feelsC: number;
  code: number;
  description: string;
  icon: string;
  windKph: number;
  humidity: number;
  location: string;
  updatedAt: number;
}

/* ------------------------------------------------------------------ */
/* 3D scenes                                                           */
/* ------------------------------------------------------------------ */

export type SceneShape =
  | 'box'
  | 'sphere'
  | 'capsule'
  | 'cylinder'
  | 'cone'
  | 'torus'
  | 'torusKnot'
  | 'plane'
  | 'ring'
  | 'icosahedron'
  | 'octahedron'
  | 'dodecahedron'
  | 'wedge';

export type Vec3 = [number, number, number];

export interface SceneObject {
  id: string;
  type: SceneShape;
  label?: string;
  color?: string;
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
  metalness?: number;
  roughness?: number;
  emissive?: string;
  emissiveIntensity?: number;
  opacity?: number;
  wireframe?: boolean;
  /** Draw the thin outline overlay. Set false for realistic, un-outlined surfaces. */
  edges?: boolean;
  spin?: Vec3;
}

export interface SceneCamera {
  position?: Vec3;
  target?: Vec3;
}

/** Body sections the imported suit can be exploded, hidden or x-rayed by. */
export type ArmorPart = 'helmet' | 'torso' | 'pelvis' | 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg';

/** One section of the suit can be isolated; the rest of the armour turns to glass. */
export type SuitFocus = 'full' | 'head' | 'torso' | 'pelvis' | 'arms' | 'hands' | 'legs' | 'feet';

/** A real 3D asset (GLB/GLTF/FBX) shown instead of procedural geometry. */
export interface SceneModel {
  /** Path inside %APPDATA%/Jarvis/models (may be nested for folder-based models). */
  file: string;
  name?: string;
  /** Uniform scale multiplier, 1 = auto-fit to the display. */
  scale?: number;
  /** Rotation around the vertical axis, in radians. */
  rotationY?: number;
  /** Optional colour applied to the suit's red plating. */
  tint?: string;
  /** Section currently isolated; everything else is ghosted. */
  focus?: SuitFocus;
  /** Sections taken off the suit. */
  hidden?: ArmorPart[];
  /** Pieces floating apart so the inside is visible. */
  exploded?: boolean;
  /** Ghost/see-through view of the armour shell. */
  xray?: boolean;
}

export interface SceneModelInfo {
  file: string;
  name: string;
  size: number;
  updatedAt: number;
}

export interface SceneDocument {
  version: 1;
  name: string;
  description?: string;
  background?: string;
  objects: SceneObject[];
  model?: SceneModel;
  camera?: SceneCamera;
  autoRotate?: boolean;
  savedAt?: string;
}

export type SceneEvent =
  | { action: 'show'; doc: SceneDocument }
  | { action: 'replace'; doc: SceneDocument }
  | { action: 'patch'; patch: ScenePatch }
  | { action: 'close' };

export interface ScenePatch {
  name?: string;
  description?: string;
  background?: string;
  camera?: SceneCamera;
  autoRotate?: boolean;
  add?: SceneObject[];
  update?: Array<Partial<SceneObject> & { id?: string }>;
  remove?: string[];
  replace?: boolean;
  doc?: SceneDocument;
}

export interface SceneSaveResult {
  ok: boolean;
  name?: string;
  path?: string;
  error?: string;
}

export interface SceneListItem {
  name: string;
  savedAt: string;
  objects: number;
}

export interface Caption {
  role: 'user' | 'assistant' | 'system';
  text: string;
}

export interface ModelInfo {
  id: string;
  context?: number;
}

export interface Settings {
  version: number;
  ai: AiSettings;
  hotkeys: HotkeySettings;
  voice: VoiceSettings;
  speaker: SpeakerSettings;
  permissions: Permissions;
  ui: UiSettings;
}

export interface PublicSettings extends Settings {
  hasApiKey: boolean;
}

export interface StatusInfo {
  whisperInstalled: boolean;
  whisperModel: string | null;
  ollamaReachable: boolean;
  ollamaModels: string[];
  appCount: number;
  version: string;
  dataDir: string;
}

export type ChatEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool'; name: string; detail: string; ok: boolean }
  | { type: 'mode'; mode: 'online' | 'offline'; note?: string }
  | { type: 'done'; text: string; provider: string }
  | { type: 'error'; message: string };

export type EmbedResult =
  | { ok: true; vector: number[]; voicedSec: number; peak: number }
  | { ok: false; reason: string };

export interface TranscribeResult {
  ok: boolean;
  text: string;
  ms: number;
  error?: string;
}

export interface VerifyResult {
  ok: boolean;
  score: number;
  reason?: string;
  skipped?: boolean;
}

export interface EnrollResult {
  ok: boolean;
  message: string;
  quality?: number;
  samples?: number;
}

export interface SetupEvent {
  kind: 'whisper' | 'ollama';
  line?: string;
  ok?: boolean;
  message?: string;
}
