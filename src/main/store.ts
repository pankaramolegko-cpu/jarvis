import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AiMode, PublicSettings, Settings, SetupEvent } from '../shared/types';
import { log } from './logger';

const FILE = () => path.join(app.getPath('userData'), 'settings.json');

export const DEFAULT_ONLINE_MODEL = 'openai/gpt-oss-120b';

// Groq shut these IDs down (llama-3.3-70b-versatile and llama-3.1-8b-instant
// were retired on 2026-08-16 for free/developer tiers), so old settings files
// are quietly pointed at a model that still exists.
const RETIRED_GROQ_MODELS = new Set([
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'llama-3.1-70b-versatile',
  'llama3-70b-8192',
  'llama3-8b-8192',
  'mixtral-8x7b-32768',
  'gemma2-9b-it',
  'qwen/qwen3-32b',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'deepseek-r1-distill-llama-70b',
]);

function migrateRetiredModel(s: Settings): boolean {
  if (!/groq\.com/i.test(s.ai.online.baseUrl)) return false;
  const current = s.ai.online.model.trim();
  if (!RETIRED_GROQ_MODELS.has(current)) return false;
  s.ai.online.model = DEFAULT_ONLINE_MODEL;
  log('retired cloud model replaced', current, '->', DEFAULT_ONLINE_MODEL);
  return true;
}

export function defaultSettings(): Settings {
  return {
    version: 1,
    ai: {
      mode: 'auto',
      online: {
        baseUrl: 'https://api.groq.com/openai/v1',
        model: DEFAULT_ONLINE_MODEL,
        keyHint: '',
      },
      offline: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'qwen2.5:3b',
      },
      temperature: 0.3,
    },
    hotkeys: {
      talk: 'Control+J',
      settings: 'Control+Alt+J',
      conversation: 'Control+Shift+J',
    },
    voice: {
      activation: 'ptt',
      silenceMs: 1400,
      sttProvider: 'auto',
      tts: true,
      ttsProvider: 'pocket',
      ttsVoice: '',
      ttsRate: 1.02,
      autoListenOnStart: false,
      wakeWord: '',
      conversationIdleMs: 30000,
    },
    speaker: {
      enabled: true,
      threshold: 0.78,
      profile: null,
    },
    permissions: {
      allowedAppIds: [],
      allowSystemSettings: true,
      allowVolume: true,
      allowWeb: false,
      allowPower: false,
      allowNotes: true,
    },
    ui: {
      alwaysOnTop: false,
      launchAtLogin: false,
      fullscreen: true,
      hideOnBlur: false,
      compact: false,
      compactAuto: false,
      compactAnchor: 'bottom-right',
      compactSize: 'medium',
      closeAction: 'ask',
    },
  };
}

let cached: Settings | null = null;
let apiKey = '';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function merge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return (patch === undefined ? base : (patch as T)) as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    const cur = out[k];
    if (isPlainObject(cur) && isPlainObject(v)) out[k] = merge(cur, v);
    else if (v !== undefined) out[k] = v;
  }
  return out as T;
}

function readKeyFromFile(raw: Record<string, unknown>): string {
  const enc = raw.apiKeyEnc;
  if (typeof enc !== 'string' || !enc) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    }
  } catch (err) {
    log('api key decrypt failed', err);
  }
  return '';
}

export function loadSettings(): Settings {
  if (cached) return cached;
  const defaults = defaultSettings();
  try {
    if (fs.existsSync(FILE())) {
      const raw = JSON.parse(fs.readFileSync(FILE(), 'utf8')) as Record<string, unknown>;
      cached = merge(defaults, raw);
      cached.version = 1;
      cached.ai.mode = (['auto', 'online', 'offline'].includes(cached.ai.mode) ? cached.ai.mode : 'auto') as AiMode;
      apiKey = readKeyFromFile(raw);
      // One-time migration from the old compact orb-first UI to the
      // full-screen HUD. Existing installs get the new dashboard once, then
      // their choices are respected on later launches.
      if (isPlainObject(raw.ui) && raw.ui.fullscreen === undefined) {
        cached.ui.fullscreen = true;
        cached.ui.compact = false;
        cached.ui.compactAuto = false;
        // A full-screen always-on-top window would sit above every other app.
        cached.ui.alwaysOnTop = false;
        saveSettings();
      }
      if (migrateRetiredModel(cached)) saveSettings();
    } else {
      cached = defaults;
    }
  } catch (err) {
    log('settings load failed, using defaults', err);
    cached = defaults;
  }
  return cached;
}

export function saveSettings(): void {
  const s = loadSettings();
  const payload: Record<string, unknown> = { ...s, apiKeyEnc: undefined };
  if (apiKey) {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        payload.apiKeyEnc = safeStorage.encryptString(apiKey).toString('base64');
      } else {
        payload.apiKeyEnc = Buffer.from(apiKey, 'utf8').toString('base64');
      }
    } catch (err) {
      log('api key encrypt failed', err);
    }
  }
  const tmp = FILE() + '.tmp';
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmp, FILE());
}

export function getApiKey(): string {
  loadSettings();
  return apiKey;
}

export function setApiKey(key: string): void {
  loadSettings();
  apiKey = key.trim();
  cached!.ai.online.keyHint = apiKey ? `…${apiKey.slice(-4)}` : '';
  saveSettings();
}

export function publicSettings(): PublicSettings {
  const s = loadSettings();
  return { ...s, hasApiKey: !!apiKey };
}

function sanitizeMode(v: unknown): AiMode | undefined {
  return v === 'auto' || v === 'online' || v === 'offline' ? v : undefined;
}

export function patchSettings(patch: unknown, extra?: { apiKey?: string }): PublicSettings {
  const s = loadSettings();
  const merged = merge(s, patch);
  merged.ai.mode = sanitizeMode(merged.ai.mode) ?? s.ai.mode;
  merged.ai.temperature = Math.max(0, Math.min(1.5, Number(merged.ai.temperature) || 0.3));
  merged.voice.silenceMs = Math.max(500, Math.min(5000, Number(merged.voice.silenceMs) || 1400));
  merged.voice.ttsRate = Math.max(0.6, Math.min(1.6, Number(merged.voice.ttsRate) || 1));
  merged.voice.conversationIdleMs = Math.max(
    5000,
    Math.min(180000, Number(merged.voice.conversationIdleMs) || 30000),
  );
  if (!['system', 'edge', 'pocket'].includes(merged.voice.ttsProvider)) merged.voice.ttsProvider = 'system';
  if (!['auto', 'local', 'cloud'].includes(merged.voice.sttProvider)) merged.voice.sttProvider = 'auto';
  merged.speaker.threshold = Math.max(0.5, Math.min(0.98, Number(merged.speaker.threshold) || 0.78));
  merged.permissions.allowedAppIds = Array.isArray(merged.permissions.allowedAppIds)
    ? Array.from(new Set(merged.permissions.allowedAppIds.filter((x): x is string => typeof x === 'string')))
    : [];
  const anchors = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  if (!anchors.includes(merged.ui.compactAnchor)) merged.ui.compactAnchor = 'bottom-right';
  if (!['small', 'medium', 'large'].includes(merged.ui.compactSize)) merged.ui.compactSize = 'medium';
  if (!['ask', 'orb', 'close'].includes(merged.ui.closeAction)) merged.ui.closeAction = 'ask';
  merged.ui.compact = !!merged.ui.compact;
  merged.ui.compactAuto = !!merged.ui.compactAuto;
  merged.ui.alwaysOnTop = !!merged.ui.alwaysOnTop;
  merged.ui.fullscreen = !!merged.ui.fullscreen;
  merged.ui.launchAtLogin = !!merged.ui.launchAtLogin;
  if (merged.ai.online.model.trim() === '') merged.ai.online.model = DEFAULT_ONLINE_MODEL;
  if (extra && typeof extra.apiKey === 'string') setApiKey(extra.apiKey);
  cached = merged;
  saveSettings();
  return publicSettings();
}

export function replaceSettings(next: Settings): void {
  cached = next;
  saveSettings();
}

export function exportSettingsForBackup(): Record<string, unknown> {
  const p = publicSettings() as unknown as Record<string, unknown>;
  return { ...p, exportedAt: new Date().toISOString() };
}
