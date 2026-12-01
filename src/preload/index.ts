import { contextBridge, ipcRenderer } from 'electron';
import type {
  Caption,
  ChatEvent,
  SceneDocument,
  SceneEvent,
  SetupEvent,
} from '../shared/types';

const invoke = ipcRenderer.invoke.bind(ipcRenderer);

const api = {
  settings: {
    get: () => invoke('settings:get'),
    patch: (patch: unknown, apiKey?: string) => invoke('settings:patch', patch, apiKey),
    setApiKey: (key: string) => invoke('api-key:set', key),
  },
  apps: {
    list: (force = false) => invoke('apps:list', force),
  },
  status: () => invoke('status:get'),
  voice: {
    verify: (pcm: ArrayBuffer) => invoke('voice:verify', pcm),
    test: (pcm: ArrayBuffer) => invoke('voice:test', pcm),
    enroll: (samples: ArrayBuffer[]) => invoke('voice:enroll', samples),
    clear: () => invoke('voice:clear'),
  },
  stt: {
    transcribe: (pcm: ArrayBuffer) => invoke('stt:transcribe', pcm),
    cancel: () => invoke('stt:cancel'),
    modelStatus: () => invoke('stt:model-status'),
    downloadModel: () => invoke('stt:model-download'),
    onModelProgress: (cb: (p: { received: number; total: number }) => void) => {
      const h = (_: unknown, data: { received: number; total: number }) => cb(data);
      ipcRenderer.on('stt:model-progress', h);
      return () => ipcRenderer.removeListener('stt:model-progress', h);
    },
  },
  tts: {
    voices: (force?: boolean) => invoke('tts:voices', force),
    status: () => invoke('tts:status'),
    synth: (text: string, voice: string, rate: number) => invoke('tts:synth', text, voice, rate),
    cancel: () => invoke('tts:cancel'),
  },
  chat: {
    send: (text: string) => invoke('chat:send', text),
    reset: () => invoke('chat:reset'),
    on: (cb: (e: ChatEvent) => void) => {
      const h = (_: unknown, data: ChatEvent) => cb(data);
      ipcRenderer.on('chat:event', h);
      return () => ipcRenderer.removeListener('chat:event', h);
    },
  },
  setup: {
    run: (kind: 'whisper' | 'ollama') => invoke('setup:run', kind),
    probe: () => invoke('setup:probe'),
    on: (cb: (e: SetupEvent) => void) => {
      const h = (_: unknown, data: SetupEvent) => cb(data);
      ipcRenderer.on('setup:event', h);
      return () => ipcRenderer.removeListener('setup:event', h);
    },
  },
  ai: {
    test: (kind: 'online' | 'offline') => invoke('ai:test', kind),
    models: (baseUrl?: string, apiKey?: string) => invoke('llm:models', { baseUrl, apiKey }),
  },
  system: {
    stats: () => invoke('system:stats'),
    weather: (force = false) => invoke('weather:get', force),
  },
  scene: {
    list: () => invoke('scenes:list'),
    save: (doc: SceneDocument, name?: string) => invoke('scenes:save', doc, name),
    load: (name: string) => invoke('scenes:load', name),
    remove: (name: string) => invoke('scenes:delete', name),
    models: () => invoke('models:list'),
    modelTextures: (file: string) => invoke('models:textures', file),
    importModel: () => invoke('models:import'),
    modelUrl: (file: string) =>
      `jarvis-model://models/${file
        .split('/')
        .filter(Boolean)
        .map((part) => encodeURIComponent(part))
        .join('/')}`,
    sync: (doc: SceneDocument) => ipcRenderer.send('scene:sync', doc),
    closed: () => ipcRenderer.send('scene:closed'),
    on: (cb: (event: SceneEvent) => void) => {
      const h = (_: unknown, event: SceneEvent) => cb(event);
      ipcRenderer.on('scene:event', h);
      return () => ipcRenderer.removeListener('scene:event', h);
    },
  },
  conversation: {
    export: (text: string) => invoke('conversation:export', text),
  },
  win: {
    hide: () => invoke('window:hide'),
    minimize: () => invoke('window:minimize'),
    show: () => invoke('window:show'),
    closeRequest: () => invoke('window:close-request'),
    closeChoice: (action: 'orb' | 'close' | 'cancel', remember: boolean) =>
      invoke('window:close-choice', action, remember),
    closePromptReady: () => ipcRenderer.send('window:close-prompt-ack'),
    onClosePrompt: (cb: () => void) => {
      const h = () => cb();
      ipcRenderer.on('window:close-prompt', h);
      return () => ipcRenderer.removeListener('window:close-prompt', h);
    },
    toggleFullscreen: () => invoke('window:toggle-fullscreen'),
    quit: () => invoke('app:quit'),
    openData: () => invoke('app:open-data'),
    openLogs: () => invoke('app:open-logs'),
    openNotes: () => invoke('app:open-notes'),
    openWindowsSettings: (page: string) => invoke('settings:open-windows', page),
  },
  ui: {
    state: (data: { state: string; level: number }) => ipcRenderer.send('ui:state', data),
    caption: (data: Caption) => ipcRenderer.send('ui:caption', data),
    collapse: () => invoke('ui:collapse'),
    expand: () => invoke('ui:expand'),
    settingsOpen: (open: boolean) => ipcRenderer.send('ui:settings-open', open),
    miniToggle: () => ipcRenderer.send('mini:toggle-talk'),
    miniContext: () => ipcRenderer.send('mini:context'),
    miniMoveBy: (dx: number, dy: number) => ipcRenderer.send('mini:move-by', { dx, dy }),
  },
  events: {
    onTalk: (cb: () => void) => {
      const h = () => cb();
      ipcRenderer.on('hotkey:talk', h);
      return () => ipcRenderer.removeListener('hotkey:talk', h);
    },
    onConversation: (cb: () => void) => {
      const h = () => cb();
      ipcRenderer.on('hotkey:conversation', h);
      return () => ipcRenderer.removeListener('hotkey:conversation', h);
    },
    onOpenSettings: (cb: () => void) => {
      const h = () => cb();
      ipcRenderer.on('ui:open-settings', h);
      return () => ipcRenderer.removeListener('ui:open-settings', h);
    },
    onSettingsChanged: (cb: (s: unknown) => void) => {
      const h = (_: unknown, s: unknown) => cb(s);
      ipcRenderer.on('settings:changed', h);
      return () => ipcRenderer.removeListener('settings:changed', h);
    },
    onState: (cb: (d: { state: string; level: number }) => void) => {
      const h = (_: unknown, d: { state: string; level: number }) => cb(d);
      ipcRenderer.on('ui:state', h);
      return () => ipcRenderer.removeListener('ui:state', h);
    },
    onCaption: (cb: (c: Caption) => void) => {
      const h = (_: unknown, c: Caption) => cb(c);
      ipcRenderer.on('ui:caption', h);
      return () => ipcRenderer.removeListener('ui:caption', h);
    },
    onMiniConfig: (cb: (c: { anchor: string; orb: number }) => void) => {
      const h = (_: unknown, c: { anchor: string; orb: number }) => cb(c);
      ipcRenderer.on('mini:config', h);
      return () => ipcRenderer.removeListener('mini:config', h);
    },
    onHotkeyStatus: (
      cb: (s: { talk: boolean; settings: boolean; conversation: boolean; error?: string; note?: string }) => void,
    ) => {
      const h = (
        _: unknown,
        s: { talk: boolean; settings: boolean; conversation: boolean; error?: string; note?: string },
      ) => cb(s);
      ipcRenderer.on('hotkeys:status', h);
      return () => ipcRenderer.removeListener('hotkeys:status', h);
    },
    onAppsUpdated: (cb: (count: number) => void) => {
      const h = (_: unknown, count: number) => cb(count);
      ipcRenderer.on('apps:updated', h);
      return () => ipcRenderer.removeListener('apps:updated', h);
    },
  },
};

contextBridge.exposeInMainWorld('jarvis', api);
