import type {
  AppEntry,
  Caption,
  ChatEvent,
  EdgeVoiceInfo,
  EnrollResult,
  ModelInfo,
  PublicSettings,
  SceneDocument,
  SceneEvent,
  SceneListItem,
  SceneModelInfo,
  SceneSaveResult,
  SetupEvent,
  StatusInfo,
  SystemStats,
  TranscribeResult,
  VerifyResult,
  WeatherInfo,
} from '../shared/types';
import { MicRecorder } from './audio';
import { initVoices, getVoices, speak, speakNeural, cancelSpeech, stripForSpeech } from './tts';
import { SceneView } from './scene';

/* ------------------------------------------------------------------ */
/* api types                                                           */
/* ------------------------------------------------------------------ */

interface JarvisApi {
  settings: {
    get(): Promise<PublicSettings>;
    patch(patch: Record<string, unknown>, apiKey?: string): Promise<PublicSettings>;
    setApiKey(key: string): Promise<PublicSettings>;
  };
  apps: { list(force?: boolean): Promise<AppEntry[]> };
  status(): Promise<StatusInfo>;
  voice: {
    verify(pcm: ArrayBuffer): Promise<VerifyResult>;
    test(pcm: ArrayBuffer): Promise<VerifyResult>;
    enroll(samples: ArrayBuffer[]): Promise<EnrollResult>;
    clear(): Promise<PublicSettings>;
  };
  stt: {
    transcribe(pcm: ArrayBuffer): Promise<TranscribeResult>;
    cancel(): Promise<void>;
    modelStatus(): Promise<{ installed: boolean; activeModel: string | null; engineInstalled: boolean }>;
    downloadModel(): Promise<{ ok: boolean; path?: string; error?: string }>;
    onModelProgress(cb: (p: { received: number; total: number }) => void): () => void;
  };
  tts: {
    voices(force?: boolean): Promise<{ ok: boolean; voices: EdgeVoiceInfo[]; error?: string }>;
    status(): Promise<{ available: boolean; reason?: string }>;
    synth(
      text: string,
      voice: string,
      rate: number,
    ): Promise<{ ok: boolean; audio?: Uint8Array; mime?: string; provider?: string; error?: string }>;
    cancel(): Promise<void>;
  };
  system: {
    stats(): Promise<SystemStats>;
    weather(force?: boolean): Promise<WeatherInfo>;
  };
  scene: {
    list(): Promise<SceneListItem[]>;
    save(doc: SceneDocument, name?: string): Promise<SceneSaveResult>;
    load(name: string): Promise<{ ok: boolean; doc?: SceneDocument; error?: string }>;
    remove(name: string): Promise<{ ok: boolean; error?: string }>;
    models(): Promise<SceneModelInfo[]>;
    modelTextures(file: string): Promise<string[]>;
    importModel(): Promise<{ ok: boolean; canceled?: boolean; file?: string; name?: string; error?: string }>;
    modelUrl(file: string): string;
    sync(doc: SceneDocument): void;
    closed(): void;
    on(cb: (event: SceneEvent) => void): () => void;
  };
  conversation: {
    export(text: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  };
  chat: {
    send(text: string): Promise<void>;
    reset(): Promise<void>;
    on(cb: (e: ChatEvent) => void): () => void;
  };
  setup: {
    run(kind: 'whisper' | 'ollama'): Promise<{ ok: boolean; message: string }>;
    probe(): Promise<unknown>;
    on(cb: (e: SetupEvent) => void): () => void;
  };
  ai: {
    test(kind: 'online' | 'offline'): Promise<{ ok: boolean; message: string; ms: number }>;
    models(baseUrl?: string, apiKey?: string): Promise<ModelInfo[]>;
  };
  win: {
    hide(): Promise<void>;
    minimize(): Promise<void>;
    show(): Promise<void>;
    closeRequest(): Promise<boolean>;
    closeChoice(action: 'orb' | 'close' | 'cancel', remember: boolean): Promise<boolean>;
    closePromptReady(): void;
    onClosePrompt(cb: () => void): () => void;
    toggleFullscreen(): Promise<boolean>;
    quit(): Promise<void>;
    openData(): Promise<void>;
    openLogs(): Promise<void>;
    openNotes(): Promise<void>;
    openWindowsSettings(page: string): Promise<void>;
  };
  ui: {
    state(data: { state: string; level: number }): void;
    caption(data: Caption): void;
    collapse(): Promise<boolean>;
    expand(): Promise<boolean>;
    settingsOpen(open: boolean): void;
    miniToggle(): void;
    miniContext(): void;
    miniMoveBy(dx: number, dy: number): void;
  };
  events: {
    onTalk(cb: () => void): () => void;
    onConversation(cb: () => void): () => void;
    onOpenSettings(cb: () => void): () => void;
    onSettingsChanged(cb: (s: PublicSettings) => void): () => void;
    onHotkeyStatus(cb: (s: { talk: boolean; settings: boolean; conversation: boolean; error?: string; note?: string }) => void): () => void;
    onAppsUpdated(cb: (count: number) => void): () => void;
  };
}

declare global {
  interface Window {
    jarvis: JarvisApi;
  }
}

const api = window.jarvis;
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */

type UiState = 'idle' | 'listening' | 'checking' | 'thinking' | 'speaking' | 'denied';

let settings: PublicSettings;
let status: StatusInfo | null = null;
let allApps: AppEntry[] = [];
let uiState: UiState = 'idle';
let busy = false;
let autoActive = false;
let autoTimer: ReturnType<typeof setTimeout> | null = null;
let typingEl: HTMLElement | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let lastAssistantText = '';
let capturingHotkey = false;
let installing: 'whisper' | 'ollama' | null = null;
let lastLevel = 0;
let lastMiniSync = 0;
let conversationMode = false;
let conversationWatch: ReturnType<typeof setInterval> | null = null;
let lastConversationActivity = 0;
let edgeVoices: EdgeVoiceInfo[] = [];
let edgeVoiceError = '';
let edgeLoading = false;
let edgeVoiceSeq = 0;
let pocketInfo: { available: boolean; reason?: string } | null = null;
let pocketSeq = 0;
let sceneView: SceneView;
let statsTimer: ReturnType<typeof setInterval> | null = null;
let weatherTimer: ReturnType<typeof setInterval> | null = null;
let clockTimer: ReturnType<typeof setInterval> | null = null;
let weatherBusy = false;
let lastStats: SystemStats | null = null;
let lastWeather: WeatherInfo | null = null;
let cameraStream: MediaStream | null = null;
let modelDownloading = false;
let conversationLog: Array<{ role: Caption['role']; text: string; at: string }> = [];
let waveformBars: HTMLElement[] = [];

const micBtn = $<HTMLButtonElement>('btn-mic');
const chatEl = $('chat');
const hudState = $('hud-state');
const hudSub = $('hud-sub');
const orb = $('orb');
const meter = $('meter');
const waveformEl = $('waveform');

const recorder = new MicRecorder({
  onLevel: (level) => {
    lastLevel = level;
    orb.style.setProperty('--level', level.toFixed(3));
    meter.style.width = `${Math.round(level * 100)}%`;
    updateWaveform(level);
    if (conversationMode && uiState === 'listening' && level > 0.08) lastConversationActivity = Date.now();
    const now = performance.now();
    if (now - lastMiniSync > 70 && uiState === 'listening') {
      lastMiniSync = now;
      pushMiniState();
    }
  },
  onUtterance: (pcm) => {
    void handleAudio(pcm);
  },
  onError: (msg) => toast(msg, true),
});

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

async function boot(): Promise<void> {
  initVoices();
  registerIpc();

  try {
    settings = await api.settings.get();
  } catch (err) {
    toast(`Could not load settings: ${(err as Error).message}`, true);
    return;
  }

  bindUi();
  sceneView = new SceneView({ onToast: toast });
  sceneView.init();
  initDashboard();
  renderSettings();
  renderChatEmpty();
  updateBadge();
  setState('idle');

  void refreshApps(false);
  void refreshStatus();

  window.speechSynthesis?.addEventListener('voiceschanged', () => {
    if (settings) fillVoices();
  });

  if (settings.voice.activation === 'auto' && settings.voice.autoListenOnStart) {
    setTimeout(() => startAutoListening(), 1200);
  }
}

function registerIpc(): void {
  api.chat.on(onChatEvent);
  api.setup.on(onSetupEvent);
  api.win.onClosePrompt(openClosePrompt);

  api.events.onTalk(() => {
    if (settingsOpen()) closeSettings();
    if (uiState === 'speaking') bargeIn();
    else if (uiState === 'listening') void stopListening();
    else if (uiState === 'idle') void startListening(false);
  });

  api.events.onConversation(() => toggleConversation());

  api.events.onOpenSettings(() => openSettings());

  api.events.onSettingsChanged((s) => {
    settings = s;
    renderCompactControls();
    renderDerived();
    // Keep the hotkey row truthful when the main process falls back to a
    // working combo because the preferred one is claimed by another app.
    if (settingsOpen()) {
      $<HTMLInputElement>('hotkey-talk').value = s.hotkeys.talk;
      $<HTMLInputElement>('hotkey-settings').value = s.hotkeys.settings;
      $<HTMLInputElement>('hotkey-conversation').value = s.hotkeys.conversation;
      $<HTMLInputElement>('conv-idle').value = String(Math.round(s.voice.conversationIdleMs / 1000));
    }
  });

  api.events.onHotkeyStatus((s) => {
    const warn = $('hotkey-warning');
    const message = s.error || s.note || '';
    if (message) {
      warn.textContent = message;
      warn.className = 'status-line warn';
      showCaption('system', message, 8000);
    } else {
      warn.textContent = 'All three hotkeys are active.';
      warn.className = 'status-line ok';
    }
  });

  api.events.onAppsUpdated(() => {
    void refreshApps(false);
  });

  api.stt.onModelProgress(({ received, total }) => {
    const wrap = $('model-progress');
    const bar = $('model-bar');
    const text = $('model-progress-text');
    const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
    wrap.classList.remove('hidden');
    bar.style.width = `${pct}%`;
    text.textContent = total
      ? `${pct}% · ${(received / 1024 / 1024).toFixed(0)} / ${(total / 1024 / 1024).toFixed(0)} MB`
      : `${(received / 1024 / 1024).toFixed(0)} MB downloaded…`;
  });
}

/* ------------------------------------------------------------------ */
/* UI helpers                                                          */
/* ------------------------------------------------------------------ */

function setState(state: UiState, sub?: string): void {
  uiState = state;
  const labels: Record<UiState, string> = {
    idle: 'Standing by',
    listening: 'Listening',
    checking: 'Verifying',
    thinking: 'Working',
    speaking: 'Speaking',
    denied: 'Access denied',
  };
  const stageLabels: Record<UiState, string> = {
    idle: 'STANDBY',
    listening: 'LISTENING',
    checking: 'VERIFYING',
    thinking: 'PROCESSING',
    speaking: 'SPEAKING',
    denied: 'DENIED',
  };
  hudState.textContent = labels[state];
  hudSub.textContent = sub ?? defaultSub(state);
  const stage = $('stage-mode');
  if (stage) stage.textContent = stageLabels[state];
  const status = $('status-mode');
  if (status) {
    status.textContent =
      state === 'listening'
        ? 'JARVIS listening'
        : state === 'thinking' || state === 'checking'
          ? 'JARVIS processing'
          : state === 'speaking'
            ? 'JARVIS speaking'
            : state === 'denied'
              ? 'Voice rejected'
              : 'JARVIS online';
  }

  orb.className = 'orb';
  if (state === 'listening') orb.classList.add('listening');
  else if (state === 'thinking' || state === 'checking') orb.classList.add('thinking');
  else if (state === 'speaking') orb.classList.add('speaking');
  else if (state === 'denied') orb.classList.add('denied');

  micBtn.classList.toggle('listening', state === 'listening');
  // Keep the mic live while Jarvis speaks so the user can barge in.
  micBtn.disabled = state === 'checking' || state === 'thinking';
  meter.style.width = state === 'listening' ? meter.style.width : '0%';
  if (state !== 'listening') {
    orb.style.setProperty('--level', '0');
    updateWaveform(0);
  }
  pushMiniState();
}

function pushMiniState(): void {
  if (!api?.ui) return;
  api.ui.state({ state: uiState, level: uiState === 'listening' ? lastLevel : 0 });
}

/* ------------------------------------------------------------------ */
/* dashboard telemetry, clock, weather, activity                       */
/* ------------------------------------------------------------------ */

function updateWaveform(level: number): void {
  if (!waveformBars.length) return;
  const active = uiState === 'listening' ? Math.max(0.08, level) : 0;
  const t = performance.now() / 130;
  waveformBars.forEach((bar, index) => {
    const wave = (Math.sin(index * 0.62 + t) + Math.sin(index * 1.31 - t * 0.7)) * 0.25 + 0.5;
    const height = active > 0 ? 0.12 + active * (0.35 + wave * 0.9) : 0.12;
    bar.style.transform = `scaleY(${Math.min(1, height).toFixed(3)})`;
  });
}

function tickClock(): void {
  const now = new Date();
  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const seconds = now.toLocaleTimeString('en-GB', { second: '2-digit' }).replace(/\D/g, '').padStart(2, '0');
  $('clock-time').textContent = time;
  $('clock-date').textContent = now
    .toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })
    .toUpperCase();
  const statusTime = $('status-time');
  if (statusTime) statusTime.textContent = `${time}:${seconds}`;
}

function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${String(hours).padStart(2, '0')}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${minutes}m`;
}

function setBar(id: string, percent: number): void {
  const bar = $(id);
  if (!bar) return;
  bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  bar.className = percent >= 90 ? 'bad' : percent >= 70 ? 'warn' : '';
}

function renderStats(stats: SystemStats): void {
  lastStats = stats;
  $('stat-cpu').textContent = `${stats.cpuPercent}%`;
  setBar('stat-cpu-bar', stats.cpuPercent);
  $('stat-cpu-model').textContent = stats.cpuModel || 'CPU';
  $('stat-cpu-cores').textContent = `${stats.cpuCores} threads`;

  $('stat-mem').textContent = `${stats.memoryPercent}%`;
  setBar('stat-mem-bar', stats.memoryPercent);
  $('stat-mem-detail').textContent = `${stats.memoryUsedGb.toFixed(1)} / ${stats.memoryTotalGb.toFixed(1)} GB`;

  $('stat-disk').textContent = stats.diskTotalGb > 0 ? `${stats.diskPercent}%` : '—';
  setBar('stat-disk-bar', stats.diskPercent);
  $('stat-disk-detail').textContent =
    stats.diskTotalGb > 0
      ? `${stats.diskUsedGb.toFixed(0)} / ${stats.diskTotalGb.toFixed(0)} GB`
      : 'Unavailable';

  $('stat-host').textContent = stats.host;
  $('stat-uptime').textContent = formatDuration(stats.systemUptimeSec);
  $('stat-power').textContent = stats.onBattery ? 'BATTERY' : 'AC';
  $('stat-idle').textContent = `${Math.floor(stats.idleSec / 60)}m`;
  const host = $('status-host');
  if (host) host.textContent = `${stats.host} · ${stats.arch}`;
}

async function pollStats(): Promise<void> {
  if (!settings) return;
  try {
    renderStats(await api.system.stats());
  } catch {
    /* telemetry is best-effort */
  }
}

const WEATHER_GLYPHS: Record<string, string> = {
  clear: '☀',
  partly: '⛅',
  cloud: '☁',
  rain: '☂',
  storm: '⚡',
  snow: '❄',
  fog: '≋',
  offline: '◌',
};

function renderWeather(weather: WeatherInfo): void {
  lastWeather = weather;
  if (!weather.ok) {
    $('top-weather-icon').textContent = WEATHER_GLYPHS.offline;
    $('top-weather-temp').textContent = '--°';
    $('top-weather-desc').textContent = 'Weather offline';
    $('weather-icon').textContent = WEATHER_GLYPHS.offline;
    $('weather-temp').textContent = '--';
    $('weather-desc').textContent = 'Uplink unavailable';
    $('weather-loc').textContent = 'No location';
    $('weather-feels').textContent = '--°';
    $('weather-wind').textContent = '-- km/h';
    $('weather-humidity').textContent = '--%';
    $('weather-updated').textContent = 'OFFLINE';
    $('status-weather').textContent = 'Weather uplink offline';
    return;
  }
  const glyph = WEATHER_GLYPHS[weather.icon] ?? WEATHER_GLYPHS.cloud;
  $('top-weather-icon').textContent = glyph;
  $('top-weather-temp').textContent = `${weather.tempC}°`;
  $('top-weather-desc').textContent = weather.description;
  $('weather-icon').textContent = glyph;
  $('weather-temp').textContent = String(weather.tempC);
  $('weather-desc').textContent = weather.description;
  $('weather-loc').textContent = weather.location;
  $('weather-feels').textContent = `${weather.feelsC}°`;
  $('weather-wind').textContent = `${weather.windKph} km/h`;
  $('weather-humidity').textContent = `${weather.humidity}%`;
  $('weather-updated').textContent = new Date(weather.updatedAt)
    .toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    .toUpperCase();
  $('status-weather').textContent = `${weather.tempC}°C · ${weather.description} · ${weather.location}`;
}

async function pollWeather(force = false): Promise<void> {
  if (weatherBusy || !settings) return;
  weatherBusy = true;
  try {
    renderWeather(await api.system.weather(force));
  } catch (err) {
    renderWeather({
      ok: false,
      error: (err as Error).message,
      tempC: 0,
      feelsC: 0,
      code: 0,
      description: 'Weather unavailable',
      icon: 'offline',
      windKph: 0,
      humidity: 0,
      location: 'Unknown',
      updatedAt: Date.now(),
    });
  } finally {
    weatherBusy = false;
  }
}

function initDashboard(): void {
  waveformEl.innerHTML = '';
  waveformBars = [];
  for (let i = 0; i < 42; i++) {
    const bar = document.createElement('span');
    bar.style.height = `${6 + Math.round(Math.abs(Math.sin(i * 0.7)) * 22)}px`;
    waveformEl.appendChild(bar);
    waveformBars.push(bar);
  }
  updateWaveform(0);
  tickClock();
  if (clockTimer) clearInterval(clockTimer);
  clockTimer = setInterval(tickClock, 1000);
  void pollStats();
  if (statsTimer) clearInterval(statsTimer);
  statsTimer = setInterval(() => void pollStats(), 2500);
  void pollWeather();
  if (weatherTimer) clearInterval(weatherTimer);
  weatherTimer = setInterval(() => void pollWeather(), 10 * 60 * 1000);
  void refreshModelStatus();
}

function addActivity(label: string, detail: string, ok = true): void {
  const list = $('activity-list');
  if (!list) return;
  list.querySelector('.activity-empty')?.remove();
  const item = document.createElement('div');
  item.className = `activity-item${ok ? '' : ' fail'}`;
  const dot = document.createElement('i');
  const name = document.createElement('strong');
  name.textContent = label;
  const text = document.createElement('span');
  text.textContent = detail;
  item.append(dot, name, text);
  list.appendChild(item);
  while (list.children.length > 30) list.firstElementChild?.remove();
  const count = $('activity-count');
  if (count) count.textContent = `${list.children.length} event${list.children.length === 1 ? '' : 's'}`;
  list.scrollTop = list.scrollHeight;
}

function logConversation(role: Caption['role'], text: string): void {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return;
  conversationLog.push({ role, text: clean, at: new Date().toISOString() });
  if (conversationLog.length > 500) conversationLog = conversationLog.slice(-500);
  const count = $('conversation-count');
  if (count) {
    count.textContent = `${conversationLog.length} message${conversationLog.length === 1 ? '' : 's'}`;
  }
}

async function refreshModelStatus(): Promise<void> {
  const label = $('stt-model-status');
  const button = $<HTMLButtonElement>('btn-install-model');
  try {
    const status = await api.stt.modelStatus();
    if (!label) return;
    if (!status.engineInstalled) {
      label.textContent = 'Engine not installed';
      if (button) button.disabled = false;
    } else if (status.installed) {
      label.textContent = `Ready · ${status.activeModel ?? 'small.en'}`;
      if (button) {
        button.disabled = true;
        button.textContent = 'Accurate model installed';
      }
    } else {
      label.textContent = `${status.activeModel ?? 'base.en'} · upgrade available`;
      if (button) {
        button.disabled = false;
        button.textContent = 'Download accurate model';
      }
    }
  } catch {
    if (label) label.textContent = 'Status unavailable';
  }
}

async function installAccurateModel(): Promise<void> {
  if (modelDownloading) return;
  modelDownloading = true;
  const button = $<HTMLButtonElement>('btn-install-model');
  const wrap = $('model-progress');
  const bar = $('model-bar');
  const text = $('model-progress-text');
  button.disabled = true;
  button.textContent = 'Downloading…';
  wrap.classList.remove('hidden');
  bar.style.width = '0%';
  text.textContent = 'Connecting to the model mirror…';
  try {
    const result = await api.stt.downloadModel();
    if (result.ok) {
      bar.style.width = '100%';
      text.textContent = 'High-accuracy model installed.';
      toast('High-accuracy speech model installed.');
      await refreshModelStatus();
      void refreshStatus();
      setTimeout(() => wrap.classList.add('hidden'), 3800);
    } else {
      text.textContent = result.error || 'Download failed.';
      toast(result.error || 'Model download failed.', true);
      button.disabled = false;
      button.textContent = 'Download accurate model';
    }
  } catch (err) {
    text.textContent = (err as Error).message;
    toast((err as Error).message, true);
    button.disabled = false;
    button.textContent = 'Download accurate model';
  } finally {
    modelDownloading = false;
  }
}

/* ------------------------------------------------------------------ */
/* camera feed                                                         */
/* ------------------------------------------------------------------ */

async function toggleCamera(): Promise<void> {
  const button = $<HTMLButtonElement>('btn-camera');
  const frame = document.querySelector<HTMLElement>('.camera-frame');
  const video = $<HTMLVideoElement>('camera-feed');
  const state = $('camera-state');

  if (cameraStream) {
    for (const track of cameraStream.getTracks()) track.stop();
    cameraStream = null;
    video.srcObject = null;
    frame?.classList.remove('on');
    button.textContent = 'Enable camera';
    state.textContent = 'OFFLINE';
    return;
  }

  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 360 } },
      audio: false,
    });
    video.srcObject = cameraStream;
    await video.play().catch(() => undefined);
    frame?.classList.add('on');
    button.textContent = 'Disable camera';
    state.textContent = 'LIVE';
    toast('Local camera feed enabled.');
  } catch (err) {
    cameraStream = null;
    video.srcObject = null;
    frame?.classList.remove('on');
    button.textContent = 'Enable camera';
    state.textContent = 'BLOCKED';
    toast(`Camera unavailable: ${(err as Error).message}`, true);
  }
}

/* ------------------------------------------------------------------ */
/* conversation export / clear                                         */
/* ------------------------------------------------------------------ */

function conversationMarkdown(): string {
  const lines: string[] = [
    '# Jarvis conversation',
    '',
    `Exported ${new Date().toLocaleString('en-GB')}`,
    '',
  ];
  for (const entry of conversationLog) {
    const who = entry.role === 'user' ? 'You' : entry.role === 'assistant' ? 'Jarvis' : 'System';
    const time = new Date(entry.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    lines.push(`**${who}** · ${time}`, '', entry.text, '');
  }
  return lines.join('\n').trim() + '\n';
}

async function exportConversation(): Promise<void> {
  if (!conversationLog.length) {
    toast('Nothing to export yet.', true);
    return;
  }
  try {
    const result = await api.conversation.export(conversationMarkdown());
    if (result.ok) toast('Conversation exported to a Markdown file.');
    else toast(result.error || 'Could not export the conversation.', true);
  } catch (err) {
    toast((err as Error).message, true);
  }
}

async function clearConversation(): Promise<void> {
  try {
    await api.chat.reset();
  } catch {
    /* clearing the local view still helps */
  }
  chatEl.innerHTML = '';
  lastAssistantText = '';
  conversationLog = [];
  const count = $('conversation-count');
  if (count) count.textContent = '0 messages';
  renderChatEmpty();
  toast('Conversation and remembered facts cleared.');
}

/* ------------------------------------------------------------------ */
/* 3D scene shortcuts                                                  */
/* ------------------------------------------------------------------ */

async function openDemoScene(): Promise<void> {
  if (!sceneView) return;
  if (sceneView.openState.value) {
    toast('A scene is already on the holographic display.');
    return;
  }
  // Saved customised suit first (keeps tint/camera), then any imported suit
  // model, then the procedural scene, then the cube.
  try {
    const saved = await window.jarvis.scene.list();
    const entry = saved.find((item) => /iron\s*man|mark \d+|armou?r/i.test(item.name));
    if (entry) {
      // Loading also pushes the doc to the viewer, so don't show it twice.
      const loaded = await window.jarvis.scene.load(entry.name);
      if (loaded.ok && loaded.doc?.model) return;
    }
  } catch {
    /* fall through to the model list */
  }
  try {
    const models = await window.jarvis.scene.models();
    const suit = models.find((item) => /iron\s*man|suit|mark|armou?r/i.test(item.name));
    if (suit) {
      sceneView.show({
        version: 1,
        name: suit.name,
        description: 'Imported suit — real geometry and PBR textures.',
        background: '#050b16',
        objects: [],
        model: { file: suit.file, name: suit.name },
        autoRotate: true,
      });
      toast(`Displaying ${suit.name}. Say “make it red”, “spin faster”, or “save this scene”.`);
      return;
    }
  } catch {
    /* fall through to the saved procedural scene */
  }
  try {
    const saved = await window.jarvis.scene.list();
    const suit = saved.find((item) => /iron\s*man|mark \d+|armou?r/i.test(item.name));
    if (suit) {
      await sceneView.load(suit.name);
      return;
    }
  } catch {
    /* fall through to the demo cube */
  }
  sceneView.show({
    version: 1,
    name: 'Holographic cube',
    description: 'Interactive demonstration — tell Jarvis what to change.',
    background: '#050b16',
    objects: [
      {
        id: 'core-cube',
        type: 'box',
        color: '#38d3ff',
        position: [0, 0.2, 0],
        rotation: [0.4, 0.6, 0],
        scale: [1.3, 1.3, 1.3],
        metalness: 0.62,
        roughness: 0.22,
        emissive: '#38d3ff',
        emissiveIntensity: 0.42,
        spin: [0.12, 0.45, 0.1],
      },
    ],
    autoRotate: true,
  });
  toast('Say “make it red”, “add a sphere”, “spin faster”, or “save this scene”.');
}

/* ------------------------------------------------------------------ */
/* captions (shown next to the floating orb)                           */
/* ------------------------------------------------------------------ */

let captionTimer: ReturnType<typeof setTimeout> | null = null;

function showCaption(role: Caption['role'], text: string, holdMs = 0): void {
  if (captionTimer) {
    clearTimeout(captionTimer);
    captionTimer = null;
  }
  const clean = text.replace(/\s+/g, ' ').trim();
  api.ui.caption({ role, text: clean });
  if (clean && holdMs > 0) {
    captionTimer = setTimeout(() => {
      captionTimer = null;
      api.ui.caption({ role, text: '' });
    }, holdMs);
  }
}

function clearCaption(delay = 0): void {
  if (captionTimer) {
    clearTimeout(captionTimer);
    captionTimer = null;
  }
  if (delay <= 0) {
    api.ui.caption({ role: 'assistant', text: '' });
    return;
  }
  captionTimer = setTimeout(() => {
    captionTimer = null;
    api.ui.caption({ role: 'assistant', text: '' });
  }, delay);
}

function defaultSub(state: UiState): string {
  if (state === 'idle') {
    if (!settings) return 'Press Ctrl+J to talk';
    if (settings.voice.activation === 'auto') {
      return settings.voice.wakeWord
        ? `Say "${settings.voice.wakeWord}"`
        : 'Listening for your voice — just speak';
    }
    const hk = settings.hotkeys.talk.replace(/Control/g, 'Ctrl');
    return `Press ${hk} to talk`;
  }
  if (state === 'listening') return 'Speak now — press the hotkey again to stop';
  if (state === 'checking') return 'Checking your voice';
  if (state === 'thinking') return 'Thinking…';
  if (state === 'speaking') return '';
  return 'I do not recognise that voice';
}

function toast(message: string, bad = false): void {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast show${bad ? ' bad' : ''}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, bad ? 5200 : 3000);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function toArrayBuffer(pcm: Float32Array): ArrayBuffer {
  return pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer;
}

/* ------------------------------------------------------------------ */
/* chat rendering                                                      */
/* ------------------------------------------------------------------ */

function renderChatEmpty(): void {
  const div = document.createElement('div');
  div.className = 'welcome';
  div.innerHTML =
    '<strong>Jarvis online.</strong><br/>' +
    'Press <span class="kbd">Ctrl</span>+<span class="kbd">J</span> and speak, or type below.<br/>' +
    'Try “show me a 3D cube”, “open the calculator”, “what is the weather?”.';
  chatEl.appendChild(div);
}

function clearWelcome(): void {
  chatEl.querySelector('.welcome')?.remove();
}

function scrollChat(): void {
  chatEl.scrollTop = chatEl.scrollHeight;
}

function addUserMessage(text: string): void {
  clearWelcome();
  const div = document.createElement('div');
  div.className = 'msg user';
  div.textContent = text;
  chatEl.appendChild(div);
  logConversation('user', text);
  scrollChat();
}

function addAssistantMessage(text: string, animate = false): void {
  clearWelcome();
  const div = document.createElement('div');
  div.className = 'msg assistant';
  const span = document.createElement('span');
  span.textContent = text;
  div.appendChild(span);

  const btn = document.createElement('button');
  btn.className = 'speak-btn';
  btn.title = 'Read aloud';
  btn.textContent = '▶ speak';
  btn.addEventListener('click', () => {
    say(text, {
      onStart: () => setState('speaking', ''),
      onEnd: () => finishSpeaking(),
    });
  });
  div.appendChild(btn);

  chatEl.appendChild(div);
  lastAssistantText = text;
  logConversation('assistant', text);

  if (animate) {
    // Soft typewriter effect, a few words at a time.
    span.textContent = '';
    let i = 0;
    const words = text.split(/(\s+)/);
    const tick = () => {
      span.textContent += words[i++] ?? '';
      if (i < words.length) {
        scrollChat();
        setTimeout(tick, 26);
      } else {
        scrollChat();
      }
    };
    tick();
  }
  scrollChat();
}

function addSystemMessage(text: string): void {
  clearWelcome();
  const div = document.createElement('div');
  div.className = 'msg system';
  div.textContent = text;
  chatEl.appendChild(div);
  logConversation('system', text);
  scrollChat();
}

function addToolChip(name: string, detail: string, ok: boolean): void {
  clearWelcome();
  const chip = document.createElement('div');
  chip.className = `tool-chip${ok ? '' : ' fail'}`;
  const dot = document.createElement('span');
  dot.className = 'dot';
  chip.appendChild(dot);
  chip.appendChild(document.createTextNode(friendlyTool(name, detail)));
  chatEl.appendChild(chip);
  addActivity(friendlyTool(name, detail).split(' · ')[0], detail, ok);
  scrollChat();
}

function friendlyTool(name: string, detail: string): string {
  const map: Record<string, string> = {
    open_app: 'launch',
    open_settings: 'settings',
    set_volume: 'volume',
    change_volume: 'volume',
    mute: 'volume',
    open_url: 'browser',
    search_web: 'web',
    write_note: 'note',
    remember: 'memory',
    get_time: 'clock',
    lock_pc: 'lock',
    list_apps: 'apps',
    show_3d_scene: '3D scene',
    update_3d_scene: '3D scene',
    save_3d_scene: '3D scene',
    load_3d_scene: '3D scene',
    close_3d_scene: '3D scene',
  };
  return `${map[name] ?? name} · ${detail}`;
}

function showTyping(): void {
  if (typingEl) return;
  const div = document.createElement('div');
  div.className = 'typing';
  div.innerHTML = '<span></span><span></span><span></span>';
  chatEl.appendChild(div);
  typingEl = div;
  scrollChat();
}

function hideTyping(): void {
  typingEl?.remove();
  typingEl = null;
}

/* ------------------------------------------------------------------ */
/* listening flow                                                      */
/* ------------------------------------------------------------------ */

async function startListening(auto: boolean): Promise<void> {
  if (busy || uiState !== 'idle' || settingsOpen() || capturingHotkey) return;
  cancelSpeech();
  try {
    await recorder.start({ auto, silenceMs: settings.voice.silenceMs });
  } catch (err) {
    setState('idle');
    toast((err as Error).message, true);
    if (conversationMode) stopConversation('Microphone problem — conversation mode off.');
    return;
  }
  if (auto) autoActive = true;
  if (conversationMode) lastConversationActivity = Date.now();
  setState(
    'listening',
    conversationMode
      ? 'Conversation mode — I am listening…'
      : auto
        ? 'I am listening…'
        : 'Speak now — press the hotkey again to stop',
  );
  // In conversation mode the previous reply stays on screen until the user
  // actually says something new.
  if (!conversationMode) clearCaption();
  if (settings.ui.compact && settings.ui.compactAuto && !settingsOpen()) {
    void api.ui.collapse();
  }
}

/** Stop Jarvis mid-sentence and listen to the user again. */
function bargeIn(): void {
  cancelSpeech();
  if (busy) return;
  setState('idle');
  if (conversationMode) lastConversationActivity = Date.now();
  void startListening(conversationMode);
}

async function stopListening(): Promise<void> {
  if (uiState !== 'listening') return;
  const pcm = await recorder.stop();
  if (autoActive) autoActive = false;
  if (pcm.length < 1600) {
    setState('idle');
    scheduleAuto();
    return;
  }
  await handleAudio(pcm);
}

async function handleAudio(pcm: Float32Array): Promise<void> {
  autoActive = false;
  if (conversationMode) lastConversationActivity = Date.now();
  if (settings.speaker.enabled && settings.speaker.profile) {
    setState('checking', 'Checking your voice');
    let v: VerifyResult;
    try {
      v = await api.voice.verify(toArrayBuffer(pcm));
    } catch (err) {
      toast((err as Error).message, true);
      setState('idle');
      scheduleAuto();
      return;
    }
    if (!v.ok) {
      setState('denied', 'Voice not recognised');
      showCaption('system', 'Voice not recognised — that is not the enrolled voice.', 3500);
      toast(`Voice not recognised (match ${(v.score * 100).toFixed(0)}%). Try again, or lower strictness.`, true);
      setTimeout(() => {
        if (uiState === 'denied') setState('idle');
        scheduleAuto(1500);
      }, 1400);
      return;
    }
  }

  setState('thinking', 'Transcribing…');
  let result: TranscribeResult;
  try {
    result = await api.stt.transcribe(toArrayBuffer(pcm));
  } catch (err) {
    toast((err as Error).message, true);
    setState('idle');
    scheduleAuto();
    return;
  }

  if (!result.ok || !result.text.trim()) {
    if (result.error) {
      toast(result.error, true);
      showCaption('system', result.error, 6000);
    } else {
      toast('I did not catch that.');
      showCaption('system', 'I did not catch that.', 3000);
    }
    setState('idle');
    void refreshStatus();
    scheduleAuto(700);
    return;
  }

  let text = result.text.trim();
  const wake = settings.voice.wakeWord.trim().toLowerCase();
  if (wake) {
    const lower = text.toLowerCase();
    if (!lower.includes(wake)) {
      setState('idle');
      scheduleAuto();
      return;
    }
    const idx = lower.indexOf(wake);
    text = (text.slice(0, idx) + text.slice(idx + wake.length)).replace(/^[,!.?\s]+/, '').trim();
    if (!text) {
      setState('idle');
      scheduleAuto();
      return;
    }
  }

  // Spoken "turn off" / "quit" ends hands-free mode instead of going to the model.
  if (conversationMode && isConversationStopPhrase(text)) {
    addUserMessage(text);
    const goodbye = 'Conversation mode off.';
    stopConversation(goodbye, false);
    if (settings.voice.tts) say(goodbye);
    return;
  }

  addUserMessage(text);
  await sendText(text);
}

async function sendText(text: string): Promise<void> {
  if (!text.trim() || busy) return;

  // Common 3D commands are handled locally so they work instantly and even
  // when the cloud model or Ollama is unavailable.
  const localSceneReply = sceneView?.tryCommand(text) ?? null;
  if (localSceneReply) {
    showCaption('user', text, 9000);
    addAssistantMessage(localSceneReply);
    showCaption('assistant', localSceneReply);
    addActivity('3D scene', localSceneReply, true);
    if (settings.voice.tts) {
      say(localSceneReply, {
        onStart: () => setState('speaking', ''),
        onEnd: () => finishSpeaking(),
      });
    } else {
      setState('idle');
      clearCaption(5000);
      scheduleAuto();
    }
    return;
  }

  busy = true;
  showCaption('user', text, 12000);
  showTyping();
  setState('thinking', 'Thinking…');
  try {
    await api.chat.send(text);
  } catch (err) {
    busy = false;
    hideTyping();
    addSystemMessage((err as Error).message);
    setState('idle');
    scheduleAuto();
  }
}

function onChatEvent(e: ChatEvent): void {
  if (e.type === 'tool') {
    hideTyping();
    addToolChip(e.name, e.detail, e.ok);
    if (busy) showTyping();
    return;
  }
  if (e.type === 'mode') {
    updateBadge(e.mode === 'online' ? 'cloud' : 'local');
    if (e.note) toast(e.note);
    return;
  }
  if (e.type === 'done') {
    busy = false;
    hideTyping();
    addAssistantMessage(e.text, true);
    showCaption('assistant', e.text);
    updateBadge(e.provider === 'cloud' ? 'cloud' : 'local');
    if (settings.voice.tts) {
      say(e.text, {
        onStart: () => setState('speaking', ''),
        onEnd: () => finishSpeaking(),
      });
    } else {
      setState('idle');
      clearCaption(7000);
      scheduleAuto();
    }
    return;
  }
  if (e.type === 'error') {
    busy = false;
    hideTyping();
    addSystemMessage(e.message);
    showCaption('system', e.message, 8000);
    setState('idle');
    scheduleAuto();
  }
}

function say(text: string, opts: { onStart?: () => void; onEnd?: () => void } = {}): void {
  if (!settings) return;
  cancelSpeech();
  const rate = settings.voice.ttsRate;
  const voiceName = settings.voice.ttsVoice || undefined;
  if (settings.voice.ttsProvider === 'edge' || settings.voice.ttsProvider === 'pocket') {
    void speakNeural(text, { voiceName, rate, ...opts });
    return;
  }
  speak(text, { voiceName, rate, ...opts });
}

function finishSpeaking(): void {
  if (uiState === 'speaking') setState('idle');
  clearCaption(4000);
  scheduleAuto(400);
}

function scheduleAuto(delay = 500): void {
  if (conversationMode) {
    scheduleConversation(delay);
    return;
  }
  if (!settings || settings.voice.activation !== 'auto') return;
  if (settingsOpen()) return;
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = setTimeout(() => {
    autoTimer = null;
    if (!busy && uiState === 'idle' && !settingsOpen() && !autoActive) void startListening(true);
  }, delay);
}

function startAutoListening(): void {
  if (!settings || settings.voice.activation !== 'auto') return;
  if (uiState !== 'idle' || busy || settingsOpen()) return;
  void startListening(true);
}

/* ------------------------------------------------------------------ */
/* conversation mode (Ctrl+Shift+J)                                    */
/* ------------------------------------------------------------------ */

function conversationIdleMs(): number {
  return Math.max(5000, Math.min(180000, Number(settings?.voice.conversationIdleMs) || 30000));
}

function startConversationWatch(): void {
  if (conversationWatch) return;
  conversationWatch = setInterval(() => {
    if (!conversationMode || uiState !== 'listening') return;
    if (Date.now() - lastConversationActivity < conversationIdleMs()) return;
    if (recorder.isRunning) recorder.cancel();
    autoActive = false;
    stopConversation('Conversation mode ended — I did not hear anything for a while.');
  }, 1000);
}

function stopConversationWatch(): void {
  if (!conversationWatch) return;
  clearInterval(conversationWatch);
  conversationWatch = null;
}

function toggleConversation(): void {
  if (!settings) return;
  if (conversationMode) stopConversation('Conversation mode off.');
  else startConversation();
}

function startConversation(): void {
  if (!settings || conversationMode) return;
  conversationMode = true;
  if (settingsOpen()) closeSettings();
  if (autoTimer) {
    clearTimeout(autoTimer);
    autoTimer = null;
  }
  lastConversationActivity = Date.now();
  startConversationWatch();
  toast(`Conversation mode on — just talk. ${settings.hotkeys.conversation.replace(/Control/g, 'Ctrl')} ends it.`);
  showCaption('system', 'Conversation mode — listening. Press the conversation hotkey again to stop.', 4500);

  if (uiState === 'speaking') {
    cancelSpeech();
    setState('idle');
  }
  if (uiState === 'listening') {
    lastConversationActivity = Date.now();
    return;
  }
  if (uiState === 'idle') void startListening(true);
  // If Jarvis is verifying/thinking, the turn finishes and scheduleAuto()
  // keeps the conversation going.
}

function stopConversation(message?: string, resumeAuto = true): void {
  if (!conversationMode) return;
  conversationMode = false;
  stopConversationWatch();
  if (autoTimer) {
    clearTimeout(autoTimer);
    autoTimer = null;
  }
  const note = message ?? 'Conversation mode off.';
  // Stop the mic first, whatever the current state. A spoken stop phrase is
  // detected while transcribing, and the recorder may still be running; if we
  // leave it on it captures the spoken confirmation and starts another turn.
  if (recorder.isRunning) recorder.cancel();
  autoActive = false;
  if (uiState === 'speaking') cancelSpeech();
  setState('idle', 'Conversation mode off');
  showCaption('system', note, 3500);
  toast(note);
  if (resumeAuto && settings.voice.activation === 'auto') scheduleAuto(600);
}

/** Phrases that mean "end hands-free mode" rather than a question for the model. */
function isConversationStopPhrase(text: string): boolean {
  const t = text
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t || t.length > 70) return false;
  const bare = t.replace(/^(please|okay|ok|jarvis|hey jarvis)\s+/g, '').trim();
  if (
    /^(turn off|switch off|shut off|shut down|disable|quit|exit|stop|stop listening|stop the conversation|end conversation|end the conversation|end|that s all|that is all|goodbye|good bye|bye|good night|i m done|we re done)$/.test(
      bare,
    )
  ) {
    return true;
  }
  return /^(turn off|switch off|shut off|disable|quit|exit|stop|end)\s+(the\s+)?(conversation|conversation mode|listening|this|it|that)$/.test(
    bare,
  );
}

function scheduleConversation(delay = 400): void {
  if (!conversationMode) return;
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = setTimeout(() => {
    autoTimer = null;
    if (!conversationMode || busy || uiState !== 'idle' || settingsOpen()) return;
    lastConversationActivity = Date.now();
    void startListening(true);
  }, delay);
}

/* ------------------------------------------------------------------ */
/* settings UI                                                         */
/* ------------------------------------------------------------------ */

function settingsOpen(): boolean {
  return !$('settings').classList.contains('hidden');
}

function openSettings(): void {
  if (conversationMode) stopConversation();
  if (uiState === 'listening') {
    recorder.cancel();
    autoActive = false;
    setState('idle');
  }
  cancelSpeech();
  if (autoTimer) clearTimeout(autoTimer);
  $('settings').classList.remove('hidden');
  api.ui.settingsOpen(true);
  renderSettings();
  void refreshStatus();
}

function closeSettings(): void {
  $('settings').classList.add('hidden');
  api.ui.settingsOpen(false);
  setState('idle');
  scheduleAuto(300);
  if (uiState === 'idle') micBtn.disabled = false;
}

/* ------------------------------------------------------------------ */
/* close prompt                                                        */
/* ------------------------------------------------------------------ */

function closePromptOpen(): boolean {
  return !$('close-modal').classList.contains('hidden');
}

function openClosePrompt(): void {
  $<HTMLInputElement>('close-remember').checked = false;
  $('close-modal').classList.remove('hidden');
  // Tell the main process the prompt is really on screen; otherwise it falls
  // back to a native dialog so the close button can never become a dead end.
  api.win.closePromptReady();
  $<HTMLButtonElement>('close-orb').focus();
}

async function answerClosePrompt(action: 'orb' | 'close' | 'cancel'): Promise<void> {
  if (!closePromptOpen()) return;
  const remember = $<HTMLInputElement>('close-remember').checked;
  $('close-modal').classList.add('hidden');
  try {
    const handled = await api.win.closeChoice(action, remember);
    if (!handled && action !== 'cancel') openClosePrompt();
  } catch {
    /* the main process owns the actual close/collapse */
  }
}

function fillVoices(): void {
  const select = $<HTMLSelectElement>('tts-voice');
  if (!select) return;
  const provider = settings.voice.ttsProvider;
  const current = settings.voice.ttsVoice;
  select.innerHTML = '';

  if (provider === 'pocket') {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'JARVIS — cloned from your voice clip';
    select.appendChild(opt);
    select.value = '';
  } else if (provider === 'edge') {
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = 'JARVIS default — British male';
    select.appendChild(defaultOpt);

    if (!edgeVoices.length) {
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.disabled = true;
      placeholder.textContent = edgeVoiceError ? 'Neural voices unavailable' : 'Loading neural voices…';
      select.appendChild(placeholder);
      if (!edgeLoading && !edgeVoiceError) void refreshEdgeVoices();
    }

    for (const voice of edgeVoices) {
      const opt = document.createElement('option');
      opt.value = voice.id;
      const gender = voice.gender === 'Male' ? 'male' : voice.gender === 'Female' ? 'female' : voice.gender;
      const detail = voice.note ?? voice.locale;
      opt.textContent = `${voice.name} — ${detail} (${gender})`;
      select.appendChild(opt);
    }

    select.value = edgeVoices.some((v) => v.id === current) ? current : '';
  } else {
    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = 'System default';
    select.appendChild(autoOpt);
    for (const v of getVoices()) {
      const opt = document.createElement('option');
      opt.value = v.name;
      opt.textContent = `${v.name} — ${v.lang}`;
      select.appendChild(opt);
    }
    select.value = current;
  }

  updateVoiceHint();
}

async function refreshEdgeVoices(force = false): Promise<void> {
  if (edgeLoading) return;
  edgeLoading = true;
  const seq = ++edgeVoiceSeq;
  try {
    const result = await api.tts.voices(force);
    if (seq !== edgeVoiceSeq) return;
    edgeVoices = result.voices;
    edgeVoiceError = result.ok ? '' : result.error ?? 'unknown error';
  } catch (err) {
    if (seq !== edgeVoiceSeq) return;
    edgeVoiceError = (err as Error).message;
  } finally {
    if (seq === edgeVoiceSeq) edgeLoading = false;
  }
  if (seq === edgeVoiceSeq) fillVoices();
}

async function refreshPocketStatus(): Promise<void> {
  const seq = ++pocketSeq;
  try {
    const status = await api.tts.status();
    if (seq !== pocketSeq) return;
    pocketInfo = { available: !!status?.available, reason: status?.reason };
  } catch {
    if (seq !== pocketSeq) return;
    pocketInfo = { available: false, reason: 'could not read the voice engine' };
  }
  fillVoices();
}

function updateVoiceHint(): void {
  const provider = settings.voice.ttsProvider;
  const providerHint = $('tts-provider-hint');
  const voiceHint = $('tts-voice-hint');
  if (providerHint) {
    providerHint.textContent =
      provider === 'pocket'
        ? 'JARVIS’s own voice, cloned from your clip. Runs offline on this PC; if it cannot start, replies fall back to Edge or Windows voices.'
        : provider === 'edge'
          ? 'Neural voices need internet. Offline, or if Microsoft blocks the service, Jarvis falls back to Windows voices.'
          : 'Windows voices work offline. Install more languages from Windows speech settings.';
  }
  if (!voiceHint) return;

  if (provider === 'pocket') {
    if (!pocketInfo) {
      voiceHint.textContent = 'Checking the cloned voice…';
      void refreshPocketStatus();
      return;
    }
    voiceHint.textContent = pocketInfo.available
      ? 'Voice ready — cloned from your reference clip, fully offline.'
      : `Unavailable (${pocketInfo.reason || 'voice engine not found'}). Replies use Edge (online) or Windows voices.`;
    return;
  }

  if (provider !== 'edge') {
    const count = getVoices().length;
    voiceHint.textContent = count
      ? `${count} Windows voice${count === 1 ? '' : 's'} installed.`
      : 'No Windows voices found — add one from Windows speech settings.';
    return;
  }

  if (edgeVoiceError) {
    voiceHint.textContent = `Could not load Edge voices (${edgeVoiceError}). Replies will use Windows voices instead.`;
    return;
  }
  if (!edgeVoices.length) {
    voiceHint.textContent = 'Loading Edge neural voices…';
    return;
  }
  const selected = edgeVoices.find((v) => v.id === settings.voice.ttsVoice);
  if (selected?.note) {
    voiceHint.textContent = `${selected.name}: ${selected.note}.`;
  } else if (selected) {
    voiceHint.textContent = `${selected.name} (${selected.locale}). Needs internet.`;
  } else {
    voiceHint.textContent = 'British male, closest to JARVIS. Needs internet; falls back to Windows voices offline.';
  }
}

function renderSettings(): void {
  const s = settings;

  ($('opt-autostart') as HTMLInputElement).checked = s.ui.launchAtLogin;
  ($('opt-fullscreen') as HTMLInputElement).checked = s.ui.fullscreen;
  ($('opt-ontop') as HTMLInputElement).checked = s.ui.alwaysOnTop;
  ($('opt-hideblur') as HTMLInputElement).checked = s.ui.hideOnBlur;
  ($('close-action') as HTMLSelectElement).value = s.ui.closeAction;
  renderCompactControls();

  ($('act-ptt') as HTMLInputElement).checked = s.voice.activation === 'ptt';
  ($('act-auto') as HTMLInputElement).checked = s.voice.activation === 'auto';
  ($('stt-provider') as HTMLSelectElement).value = s.voice.sttProvider;
  $<HTMLInputElement>('wake-word').value = s.voice.wakeWord;
  const sil = $<HTMLInputElement>('silence');
  sil.value = String(s.voice.silenceMs);
  $('silence-val').textContent = `${(s.voice.silenceMs / 1000).toFixed(1)} s`;
  $('conv-idle-val').textContent = `${Math.round(s.voice.conversationIdleMs / 1000)} s`;
  ($('opt-tts') as HTMLInputElement).checked = s.voice.tts;
  ($('tts-provider') as HTMLSelectElement).value = s.voice.ttsProvider;
  fillVoices();
  if (s.voice.ttsProvider === 'pocket') void refreshPocketStatus();
  const rate = $<HTMLInputElement>('tts-rate');
  rate.value = String(s.voice.ttsRate);
  $('tts-rate-val').textContent = `${s.voice.ttsRate.toFixed(2)}×`;

  ($('opt-speaker') as HTMLInputElement).checked = s.speaker.enabled;
  const th = $<HTMLInputElement>('speaker-threshold');
  th.value = String(s.speaker.threshold);
  $('threshold-val').textContent = `${Math.round(s.speaker.threshold * 100)}%`;
  $('speaker-status').textContent = s.speaker.profile
    ? `Profile active · ${s.speaker.profile.samples} samples · quality ${Math.round(s.speaker.profile.quality * 100)}%`
    : 'No voice profile yet';
  ($('btn-voice-test') as HTMLButtonElement).disabled = !s.speaker.profile;
  ($('btn-voice-clear') as HTMLButtonElement).disabled = !s.speaker.profile;
  $('speaker-test-result').textContent = '';

  ($('mode-auto') as HTMLInputElement).checked = s.ai.mode === 'auto';
  ($('mode-online') as HTMLInputElement).checked = s.ai.mode === 'online';
  ($('mode-offline') as HTMLInputElement).checked = s.ai.mode === 'offline';
  const keyInput = $<HTMLInputElement>('api-key');
  keyInput.value = '';
  keyInput.placeholder = s.hasApiKey ? `Saved (…${s.ai.online.keyHint.replace(/^…/, '')}) — paste to replace` : 'gsk_…';
  $<HTMLInputElement>('online-model').value = s.ai.online.model;
  $<HTMLInputElement>('online-base').value = s.ai.online.baseUrl;
  const pick = $<HTMLSelectElement>('online-model-pick');
  pick.classList.add('hidden');
  pick.innerHTML = '';
  $('model-hint').textContent =
    'Groq retires models from time to time. Press Load models to see what your key can use right now.';
  $<HTMLInputElement>('offline-model').value = s.ai.offline.model;
  $<HTMLInputElement>('offline-base').value = s.ai.offline.baseUrl;
  const temp = $<HTMLInputElement>('temperature');
  temp.value = String(s.ai.temperature);
  $('temp-val').textContent = s.ai.temperature.toFixed(2);

  ($('perm-settings') as HTMLInputElement).checked = s.permissions.allowSystemSettings;
  ($('perm-volume') as HTMLInputElement).checked = s.permissions.allowVolume;
  ($('perm-web') as HTMLInputElement).checked = s.permissions.allowWeb;
  ($('perm-power') as HTMLInputElement).checked = s.permissions.allowPower;
  ($('perm-notes') as HTMLInputElement).checked = s.permissions.allowNotes;

  $<HTMLInputElement>('hotkey-talk').value = s.hotkeys.talk;
  $<HTMLInputElement>('hotkey-settings').value = s.hotkeys.settings;
  $<HTMLInputElement>('hotkey-conversation').value = s.hotkeys.conversation;
  $<HTMLInputElement>('conv-idle').value = String(Math.round(s.voice.conversationIdleMs / 1000));
  $('activation-hint').textContent =
    s.voice.activation === 'auto'
      ? 'The microphone stays open for your voice, then pauses while Jarvis speaks.'
      : 'Press the hotkey once, speak, and Jarvis stops when you go quiet.';

  renderDerived();
  renderAppList();
}

function renderCompactControls(): void {
  if (!settings) return;
  const compact = $<HTMLInputElement>('opt-compact');
  const auto = $<HTMLInputElement>('opt-compact-auto');
  const anchor = $<HTMLSelectElement>('compact-anchor');
  const size = $<HTMLSelectElement>('compact-size');
  if (compact) compact.checked = settings.ui.compact;
  if (auto) {
    auto.checked = settings.ui.compactAuto;
    auto.disabled = !settings.ui.compact;
  }
  if (anchor) anchor.value = settings.ui.compactAnchor;
  if (size) size.value = settings.ui.compactSize;
}

function renderDerived(): void {
  const s = settings;
  const modeLabel = s.ai.mode === 'auto' ? 'Auto' : s.ai.mode === 'online' ? 'Cloud (Groq)' : 'Offline (Ollama)';
  const shortMode = s.ai.mode === 'auto' ? 'Auto' : s.ai.mode === 'online' ? 'Cloud' : 'Local';
  const act = s.voice.activation === 'auto' ? 'Always listening' : `Push to talk (${s.hotkeys.talk.replace(/Control/g, 'Ctrl')})`;
  const shortAct = s.voice.activation === 'auto' ? 'Always listening' : 'Push to talk';
  const sttLabel =
    s.voice.sttProvider === 'cloud' ? 'Cloud Whisper' : s.voice.sttProvider === 'local' ? 'Local Whisper' : 'Auto · cloud/local';
  const ttsLabel = !s.voice.tts
    ? 'Muted'
    : s.voice.ttsProvider === 'pocket'
      ? 'JARVIS cloned'
      : s.voice.ttsProvider === 'edge'
        ? 'JARVIS neural'
        : 'Windows system';

  $('general-mode').textContent = modeLabel;
  $('general-activation').textContent = act;
  $('general-speaker').textContent = s.speaker.enabled ? (s.speaker.profile ? 'On — your voice only' : 'On — not enrolled') : 'Off';
  $('general-apps').textContent = String(s.permissions.allowedAppIds.length);
  $('app-count').textContent = `${s.permissions.allowedAppIds.length} allowed`;

  const set = (id: string, text: string): void => {
    const el = $(id);
    if (el) el.textContent = text;
  };
  set('link-ai', shortMode);
  set('link-stt', sttLabel);
  set('link-tts', ttsLabel);
  set('link-activation', shortAct);
  set('link-apps', String(s.permissions.allowedAppIds.length));
  set(
    'status-hotkey',
    `${s.hotkeys.talk.replace(/Control/g, 'Ctrl')} talk · ${s.hotkeys.conversation.replace(/Control/g, 'Ctrl')} hands-free`,
  );

  $('key-hint').textContent = s.hasApiKey
    ? 'Key saved and encrypted with Windows DPAPI on this PC.'
    : 'Stored encrypted with Windows DPAPI on this PC. Get a key at console.groq.com.';
  updateBadge();
}

function updateBadge(forced?: 'local' | 'cloud'): void {
  const badge = $('mode-badge');
  const mode: 'auto' | 'local' | 'cloud' =
    forced ?? (settings.ai.mode === 'online' ? 'cloud' : settings.ai.mode === 'offline' ? 'local' : 'auto');
  badge.textContent = mode === 'cloud' ? 'CLOUD' : mode === 'local' ? 'LOCAL' : 'AUTO';
  badge.className = `badge${mode === 'local' ? ' local' : ''}`;
}

async function refreshSettings(): Promise<void> {
  try {
    settings = await api.settings.get();
    renderDerived();
  } catch {
    /* ignore */
  }
}

async function save(patch: Record<string, unknown>, apiKey?: string): Promise<void> {
  try {
    settings = await api.settings.patch(patch, apiKey);
    renderDerived();
  } catch (err) {
    toast(`Save failed: ${(err as Error).message}`, true);
  }
}

async function refreshApps(force: boolean): Promise<void> {
  try {
    allApps = await api.apps.list(force);
    renderAppList();
    const c = $('app-count');
    if (c) c.textContent = `${settings.permissions.allowedAppIds.length} allowed · ${allApps.length} found`;
  } catch (err) {
    toast(`App scan failed: ${(err as Error).message}`, true);
  }
}

function renderAppList(): void {
  const list = $('app-list');
  if (!list) return;
  const filter = $<HTMLInputElement>('app-search').value.toLowerCase().trim();
  const allowed = new Set(settings.permissions.allowedAppIds);
  const items = allApps.filter((a) => !filter || a.name.toLowerCase().includes(filter)).slice(0, 400);

  list.innerHTML = '';
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'hint';
    empty.style.padding = '10px 4px';
    empty.textContent = allApps.length ? 'No apps match that search.' : 'Scanning installed apps…';
    list.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const app of items) {
    const row = document.createElement('label');
    row.className = 'app-item';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = allowed.has(app.id);
    box.addEventListener('change', () => {
      const set = new Set(settings.permissions.allowedAppIds);
      if (box.checked) set.add(app.id);
      else set.delete(app.id);
      const next = Array.from(set);
      settings.permissions.allowedAppIds = next;
      renderDerived();
      void save({ permissions: { allowedAppIds: next } });
    });
    const name = document.createElement('span');
    name.textContent = app.name;
    const src = document.createElement('span');
    src.className = 'src';
    src.textContent = app.source === 'uwp' ? 'store' : 'win32';
    row.append(box, name, src);
    frag.appendChild(row);
  }
  list.appendChild(frag);
}

async function refreshStatus(): Promise<void> {
  try {
    status = await api.status();
  } catch {
    return;
  }
  const s = status;
  $('voice-banner').classList.toggle('hidden', s.whisperInstalled);
  $('about-version').textContent = s.version;
  $('about-whisper').textContent = s.whisperInstalled ? `Ready · ${s.whisperModel ?? 'model'}` : 'Not installed';
  $('ai-whisper').textContent = s.whisperInstalled ? `Ready · ${s.whisperModel ?? ''}` : 'Not installed';
  $('ai-ollama').textContent = s.ollamaReachable
    ? `Running · ${s.ollamaModels.length} model${s.ollamaModels.length === 1 ? '' : 's'}`
    : 'Not running';
  $('ai-ollama').className = s.ollamaReachable ? 'ok' : '';
  const c = $('app-count');
  if (c) c.textContent = `${settings.permissions.allowedAppIds.length} allowed · ${s.appCount} found`;
}

/* ------------------------------------------------------------------ */
/* bindings                                                            */
/* ------------------------------------------------------------------ */

function bindUi(): void {
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-compact').addEventListener('click', () => void api.ui.collapse());
  $('btn-close-settings').addEventListener('click', closeSettings);
  $('btn-min').addEventListener('click', () => void api.win.minimize());
  $('btn-close').addEventListener('click', () => {
    void api.win.closeRequest();
  });
  $('close-orb').addEventListener('click', () => void answerClosePrompt('orb'));
  $('close-quit').addEventListener('click', () => void answerClosePrompt('close'));
  $('close-cancel').addEventListener('click', () => void answerClosePrompt('cancel'));
  $('close-modal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) void answerClosePrompt('cancel');
  });
  $('btn-quit').addEventListener('click', () => void api.win.quit());
  $('btn-open-data').addEventListener('click', () => void api.win.openData());
  $('btn-open-logs').addEventListener('click', () => void api.win.openLogs());
  $('btn-open-notes').addEventListener('click', () => void api.win.openNotes());
  $('banner-install').addEventListener('click', () => {
    openSettings();
    switchTab('about');
    void runInstaller('whisper');
  });

  $('btn-fullscreen').addEventListener('click', () => void api.win.toggleFullscreen());
  $('btn-scene').addEventListener('click', openDemoScene);
  $('btn-camera').addEventListener('click', () => void toggleCamera());
  $('btn-quick-talk').addEventListener('click', () => {
    if (settingsOpen()) closeSettings();
    if (uiState === 'speaking') bargeIn();
    else if (uiState === 'listening') void stopListening();
    else if (uiState === 'idle') void startListening(false);
  });
  $('btn-quick-conversation').addEventListener('click', () => toggleConversation());
  $('btn-quick-scene').addEventListener('click', openDemoScene);
  $('btn-quick-settings').addEventListener('click', openSettings);
  $('btn-extract').addEventListener('click', () => void exportConversation());
  $('btn-clear-chat').addEventListener('click', () => void clearConversation());

  $('btn-clear-memory').addEventListener('click', () => void clearConversation());

  micBtn.addEventListener('click', () => {
    if (uiState === 'listening') void stopListening();
    else if (uiState === 'speaking') bargeIn();
    else if (uiState === 'idle') void startListening(conversationMode);
  });

  const input = $<HTMLInputElement>('input');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      addUserMessage(text);
      void sendText(text);
    }
  });
  $('btn-send').addEventListener('click', () => {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    addUserMessage(text);
    void sendText(text);
  });

  // tabs
  for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('#tabs button'))) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab || 'general'));
  }

  // general
  bindToggle('opt-autostart', (v) => save({ ui: { launchAtLogin: v } }));
  bindToggle('opt-fullscreen', (v) => save({ ui: { fullscreen: v } }));
  bindToggle('opt-ontop', (v) => save({ ui: { alwaysOnTop: v } }));
  bindToggle('opt-hideblur', (v) => save({ ui: { hideOnBlur: v } }));
  $('close-action').addEventListener('change', (e) => {
    void save({ ui: { closeAction: (e.target as HTMLSelectElement).value } });
  });
  bindToggle('opt-compact', (v) => save({ ui: { compact: v } }).then(() => renderCompactControls()));
  bindToggle('opt-compact-auto', (v) => save({ ui: { compactAuto: v } }));
  $('compact-anchor').addEventListener('change', (e) => {
    void save({ ui: { compactAnchor: (e.target as HTMLSelectElement).value } });
  });
  $('compact-size').addEventListener('change', (e) => {
    void save({ ui: { compactSize: (e.target as HTMLSelectElement).value } });
  });

  // voice
  $('act-ptt').addEventListener('change', () => {
    if (($('act-ptt') as HTMLInputElement).checked) {
      stopAuto();
      void save({ voice: { activation: 'ptt' } }).then(() => setState('idle'));
    }
  });
  $('act-auto').addEventListener('change', () => {
    if (($('act-auto') as HTMLInputElement).checked) {
      void save({ voice: { activation: 'auto', autoListenOnStart: true } }).then(() => {
        autoActive = false;
        if (!settingsOpen()) startAutoListening();
      });
    }
  });
  bindText('wake-word', (v) => save({ voice: { wakeWord: v } }));

  $('stt-provider').addEventListener('change', (e) => {
    void save({ voice: { sttProvider: (e.target as HTMLSelectElement).value } });
  });

  const silence = $<HTMLInputElement>('silence');
  silence.addEventListener('input', () => {
    $('silence-val').textContent = `${(Number(silence.value) / 1000).toFixed(1)} s`;
  });
  silence.addEventListener('change', () => save({ voice: { silenceMs: Number(silence.value) } }));

  const convIdle = $<HTMLInputElement>('conv-idle');
  convIdle.addEventListener('input', () => {
    $('conv-idle-val').textContent = `${Number(convIdle.value)} s`;
  });
  convIdle.addEventListener('change', () => save({ voice: { conversationIdleMs: Number(convIdle.value) * 1000 } }));

  bindToggle('opt-tts', (v) => {
    if (!v) cancelSpeech();
    void save({ voice: { tts: v } });
  });

  $<HTMLSelectElement>('tts-voice').addEventListener('change', (e) => {
    void save({ voice: { ttsVoice: (e.target as HTMLSelectElement).value } });
  });

  $('tts-provider').addEventListener('change', (e) => {
    const ttsProvider = (e.target as HTMLSelectElement).value as 'system' | 'edge' | 'pocket';
    cancelSpeech();
    void save({ voice: { ttsProvider, ttsVoice: '' } }).then(() => {
      fillVoices();
      if (ttsProvider === 'pocket') void refreshPocketStatus();
    });
  });

  $('btn-tts-add-voices').addEventListener('click', () => {
    void api.win.openWindowsSettings('speech');
  });

  $('btn-tts-refresh').addEventListener('click', () => {
    if (settings.voice.ttsProvider === 'edge') {
      edgeVoiceError = '';
      edgeVoices = [];
      void refreshEdgeVoices(true);
    } else if (settings.voice.ttsProvider === 'pocket') {
      pocketInfo = null;
      void refreshPocketStatus();
    } else {
      fillVoices();
    }
  });

  const rate = $<HTMLInputElement>('tts-rate');
  rate.addEventListener('input', () => {
    $('tts-rate-val').textContent = `${Number(rate.value).toFixed(2)}×`;
  });
  rate.addEventListener('change', () => save({ voice: { ttsRate: Number(rate.value) } }));

  $('btn-tts-test').addEventListener('click', () => {
    say('All systems nominal. I am ready when you are.', {
      onStart: () => setState('speaking', ''),
      onEnd: () => finishSpeaking(),
    });
  });

  const threshold = $<HTMLInputElement>('speaker-threshold');
  threshold.addEventListener('input', () => {
    $('threshold-val').textContent = `${Math.round(Number(threshold.value) * 100)}%`;
  });
  threshold.addEventListener('change', () => save({ speaker: { threshold: Number(threshold.value) } }));

  bindToggle('opt-speaker', (v) => save({ speaker: { enabled: v } }));

  $('btn-enroll').addEventListener('click', () => void runEnrollment());
  $('btn-voice-test').addEventListener('click', () => void runVoiceTest());
  $('btn-voice-clear').addEventListener('click', async () => {
    settings = await api.voice.clear();
    renderSettings();
    toast('Voice profile removed.');
  });

  // AI
  for (const id of ['mode-auto', 'mode-online', 'mode-offline'] as const) {
    $(id).addEventListener('change', () => {
      const el = $(id) as HTMLInputElement;
      if (!el.checked) return;
      void save({ ai: { mode: el.value } });
    });
  }
  bindText('online-model', (v) => save({ ai: { online: { model: v } } }));
  bindText('online-base', (v) => save({ ai: { online: { baseUrl: v } } }));
  bindText('offline-model', (v) => save({ ai: { offline: { model: v } } }));
  bindText('offline-base', (v) => save({ ai: { offline: { baseUrl: v } } }));

  const temp = $<HTMLInputElement>('temperature');
  temp.addEventListener('input', () => {
    $('temp-val').textContent = Number(temp.value).toFixed(2);
  });
  temp.addEventListener('change', () => save({ ai: { temperature: Number(temp.value) } }));

  $('btn-save-key').addEventListener('click', async () => {
    const key = $<HTMLInputElement>('api-key').value.trim();
    if (!key) {
      toast('Paste a key first.', true);
      return;
    }
    settings = await api.settings.setApiKey(key);
    ($('api-key') as HTMLInputElement).value = '';
    renderSettings();
    toast('API key saved.');
  });

  $('btn-test-online').addEventListener('click', () => void testAi('online'));
  $('btn-test-offline').addEventListener('click', () => void testAi('offline'));
  $('btn-load-models').addEventListener('click', () => void loadCloudModels());
  $('online-model-pick').addEventListener('change', (e) => {
    const id = (e.target as HTMLSelectElement).value;
    if (!id) return;
    $<HTMLInputElement>('online-model').value = id;
    void save({ ai: { online: { model: id } } });
    toast(`Cloud model set to ${id}`);
  });
  $('btn-install-ollama').addEventListener('click', () => void runInstaller('ollama'));
  $('btn-install-whisper').addEventListener('click', () => void runInstaller('whisper'));
  $('btn-install-model').addEventListener('click', () => void installAccurateModel());

  // permissions
  bindToggle('perm-settings', (v) => save({ permissions: { allowSystemSettings: v } }));
  bindToggle('perm-volume', (v) => save({ permissions: { allowVolume: v } }));
  bindToggle('perm-web', (v) => save({ permissions: { allowWeb: v } }));
  bindToggle('perm-power', (v) => save({ permissions: { allowPower: v } }));
  bindToggle('perm-notes', (v) => save({ permissions: { allowNotes: v } }));

  $('app-search').addEventListener('input', renderAppList);
  $('btn-refresh-apps').addEventListener('click', () => {
    toast('Rescanning installed apps…');
    void refreshApps(true);
  });
  $('btn-allow-all').addEventListener('click', () => {
    const filter = $<HTMLInputElement>('app-search').value.toLowerCase().trim();
    const set = new Set(settings.permissions.allowedAppIds);
    for (const a of allApps) if (!filter || a.name.toLowerCase().includes(filter)) set.add(a.id);
    const next = Array.from(set);
    settings.permissions.allowedAppIds = next;
    renderDerived();
    renderAppList();
    void save({ permissions: { allowedAppIds: next } });
  });
  $('btn-block-all').addEventListener('click', () => {
    settings.permissions.allowedAppIds = [];
    renderDerived();
    renderAppList();
    void save({ permissions: { allowedAppIds: [] } });
  });

  // hotkeys
  $('btn-hotkey-talk').addEventListener('click', () => captureHotkey('hotkeys', 'talk', 'btn-hotkey-talk'));
  $('btn-hotkey-settings').addEventListener('click', () => captureHotkey('hotkeys', 'settings', 'btn-hotkey-settings'));
  $('btn-hotkey-conversation').addEventListener('click', () =>
    captureHotkey('hotkeys', 'conversation', 'btn-hotkey-conversation'),
  );
  $('btn-reset-hotkeys').addEventListener('click', () => {
    void save({
      hotkeys: { talk: 'Control+J', settings: 'Control+Alt+J', conversation: 'Control+Shift+J' },
    }).then(() => {
      renderSettings();
      toast('Hotkeys reset.');
    });
  });

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || capturingHotkey) return;
    if (closePromptOpen()) {
      e.preventDefault();
      e.stopPropagation();
      void answerClosePrompt('cancel');
      return;
    }
    if (settingsOpen()) {
      closeSettings();
      return;
    }
    if (sceneView?.openState.value) sceneView.close();
  });
}

function bindToggle(id: string, fn: (v: boolean) => void): void {
  const el = $(id) as HTMLInputElement;
  el.addEventListener('change', () => fn(el.checked));
}

function bindText(id: string, fn: (v: string) => void): void {
  const el = $(id) as HTMLInputElement;
  el.addEventListener('change', () => fn(el.value.trim()));
}

function switchTab(name: string): void {
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#tabs button'))) {
    b.classList.toggle('active', b.dataset.tab === name);
  }
  for (const p of Array.from(document.querySelectorAll<HTMLElement>('.tab-panel'))) {
    p.classList.toggle('active', p.dataset.panel === name);
  }
  $('settings').scrollTop = 0;
}

function captureHotkey(
  group: 'hotkeys',
  key: 'talk' | 'settings' | 'conversation',
  buttonId: string,
): void {
  if (capturingHotkey) return;
  capturingHotkey = true;
  const btn = $<HTMLButtonElement>(buttonId);
  const original = btn.textContent;
  btn.textContent = 'Press keys…';

  const cleanup = () => {
    capturingHotkey = false;
    window.removeEventListener('keydown', onKey, true);
    btn.textContent = original;
  };

  const onKey = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      cleanup();
      return;
    }
    const accel = toAccelerator(e);
    if (!accel) return;
    cleanup();
    void save({ [group]: { [key]: accel } }).then(() => {
      renderSettings();
      toast(`Hotkey set to ${accel.replace(/Control/g, 'Ctrl')}`);
    });
  };
  window.addEventListener('keydown', onKey, true);
}

function toAccelerator(e: KeyboardEvent): string | null {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Control');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Super');

  const k = e.key;
  if (['Control', 'Alt', 'Shift', 'Meta', 'Escape', 'Tab'].includes(k)) return null;

  let main: string | null = null;
  if (/^[a-zA-Z]$/.test(k)) main = k.toUpperCase();
  else if (/^[0-9]$/.test(k)) main = k;
  else if (/^F([1-9]|1[0-2])$/.test(k)) main = k;
  else if (k === ' ') main = 'Space';
  else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete'].includes(k))
    main = k;
  else if (k.length === 1 && /[;'/,.\-=\[\]\\`]/.test(k)) main = k;

  if (!main) return null;
  if (!parts.length && !/^F\d+$/.test(main)) return null;
  return [...parts, main].join('+');
}

/* ------------------------------------------------------------------ */
/* voice enrollment                                                    */
/* ------------------------------------------------------------------ */

async function runEnrollment(): Promise<void> {
  if (busy || uiState !== 'idle') return;
  stopAuto();
  const takes = 3;
  const ms = 4200;
  const samples: Float32Array[] = [];
  const progress = $('enroll-progress');
  progress.classList.remove('hidden');
  setEnroll(0, 'Get ready — three short takes.');

  const btn = $<HTMLButtonElement>('btn-enroll');
  btn.disabled = true;
  try {
    for (let i = 0; i < takes; i++) {
      setEnroll(i / takes, `Take ${i + 1} of ${takes}: starting in 2 seconds…`);
      await sleep(2000);
      await recorder.start({ auto: false });
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        await sleep(80);
        const frac = (performance.now() - t0) / ms;
        setEnroll((i + frac) / takes, `Take ${i + 1} of ${takes}: speak naturally…`);
      }
      const pcm = await recorder.stop();
      samples.push(pcm);
      setEnroll((i + 1) / takes, `Take ${i + 1} captured.`);
      await sleep(500);
    }
    setEnroll(1, 'Building your voice profile…');
    const res = await api.voice.enroll(samples.map(toArrayBuffer));
    if (res.ok) {
      settings = await api.settings.get();
      setEnroll(1, res.message);
      toast(res.message);
      renderSettings();
    } else {
      setEnroll(0, res.message);
      toast(res.message, true);
    }
  } catch (err) {
    setEnroll(0, (err as Error).message);
    toast((err as Error).message, true);
  } finally {
    btn.disabled = false;
    setTimeout(() => progress.classList.add('hidden'), 4000);
  }
}

function setEnroll(fraction: number, text: string): void {
  ($('enroll-bar') as HTMLElement).style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
  $('enroll-text').textContent = text;
}

async function runVoiceTest(): Promise<void> {
  if (!settings.speaker.profile) {
    toast('Enroll your voice first.', true);
    return;
  }
  const out = $('speaker-test-result');
  out.textContent = 'Recording for 4 seconds… speak normally.';
  out.className = 'status-line';
  try {
    await recorder.start({ auto: false });
    await sleep(4000);
    const pcm = await recorder.stop();
    const res = await api.voice.test(toArrayBuffer(pcm));
    if (res.reason && res.score === 0) {
      out.textContent = res.reason;
      out.className = 'status-line bad';
      return;
    }
    const pct = Math.round(res.score * 100);
    const passed = res.score >= settings.speaker.threshold;
    out.textContent = `Match ${pct}% (threshold ${Math.round(settings.speaker.threshold * 100)}%) — ${
      passed ? 'recognised as you.' : 'not recognised. Lower strictness or re-enroll.'
    }`;
    out.className = `status-line ${passed ? 'ok' : 'bad'}`;
  } catch (err) {
    out.textContent = (err as Error).message;
    out.className = 'status-line bad';
  }
}

function stopAuto(): void {
  autoActive = false;
  if (autoTimer) {
    clearTimeout(autoTimer);
    autoTimer = null;
  }
  if (uiState === 'listening' && recorder.isRunning) {
    recorder.cancel();
    setState('idle');
  }
}

/* ------------------------------------------------------------------ */
/* status / AI tests / installers                                      */
/* ------------------------------------------------------------------ */

function errorText(err: unknown): string {
  return (err as Error).message.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
}

async function loadCloudModels(): Promise<void> {
  const btn = $<HTMLButtonElement>('btn-load-models');
  const pick = $<HTMLSelectElement>('online-model-pick');
  const hint = $('model-hint');
  const baseUrl = $<HTMLInputElement>('online-base').value.trim();
  const typedKey = $<HTMLInputElement>('api-key').value.trim();

  btn.disabled = true;
  const label = btn.textContent || 'Load models';
  btn.textContent = 'Loading…';
  hint.textContent = 'Asking the provider which models this key can use…';

  try {
    const models = await api.ai.models(baseUrl, typedKey || undefined);
    if (!models.length) throw new Error('The provider returned no chat models for this key.');
    pick.innerHTML = '';
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.context ? `${m.id}  ·  ${Math.round(m.context / 1000)}k context` : m.id;
      pick.appendChild(opt);
    }
    const current = $<HTMLInputElement>('online-model').value.trim();
    pick.value = models.some((m) => m.id === current) ? current : models[0].id;
    pick.classList.remove('hidden');
    hint.textContent = `${models.length} models available with this key. Picking one saves it right away.`;
  } catch (err) {
    pick.classList.add('hidden');
    hint.textContent = errorText(err);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function testAi(kind: 'online' | 'offline'): Promise<void> {  const out = $(kind === 'online' ? 'online-result' : 'offline-result');
  out.textContent = 'Testing…';
  out.className = 'status-line';
  const btn = $<HTMLButtonElement>(kind === 'online' ? 'btn-test-online' : 'btn-test-offline');
  btn.disabled = true;
  try {
    const res = await api.ai.test(kind);
    out.textContent = `${res.ok ? '✓' : '✕'} ${res.message}${res.ms ? ` (${(res.ms / 1000).toFixed(1)}s)` : ''}`;
    out.className = `status-line ${res.ok ? 'ok' : 'bad'}`;
    void refreshStatus();
  } finally {
    btn.disabled = false;
  }
}

function onSetupEvent(e: SetupEvent): void {
  const log = $('setup-log');
  if (e.line) {
    log.classList.remove('hidden');
    log.textContent += `${e.line}\n`;
    log.scrollTop = log.scrollHeight;
    const lines = log.textContent.split('\n');
    if (lines.length > 300) log.textContent = lines.slice(-300).join('\n');
  }
  if (e.ok !== undefined && e.message) {
    log.classList.remove('hidden');
    log.textContent += `\n${e.ok ? '✓' : '✕'} ${e.message}\n`;
    log.scrollTop = log.scrollHeight;
    toast(e.message, !e.ok);
    void refreshStatus();
  }
}

async function runInstaller(kind: 'whisper' | 'ollama'): Promise<void> {
  if (installing) {
    toast('An installer is already running.', true);
    return;
  }
  installing = kind;
  const log = $('setup-log');
  log.classList.remove('hidden');
  log.textContent = kind === 'whisper' ? 'Installing local speech engine…\n' : 'Installing Ollama and model…\n';
  const btn = $<HTMLButtonElement>(kind === 'whisper' ? 'btn-install-whisper' : 'btn-install-ollama');
  btn.disabled = true;
  try {
    const res = await api.setup.run(kind);
    toast(res.message, !res.ok);
    await refreshStatus();
    if (kind === 'whisper' && res.ok) {
      log.textContent += '✓ Speech engine ready.\n';
    }
  } catch (err) {
    toast((err as Error).message, true);
    log.textContent += `✕ ${(err as Error).message}\n`;
  } finally {
    installing = null;
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ */

boot().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  toast(`Startup error: ${(err as Error).message}`, true);
});

// Keep the last spoken text accessible for debugging/console use.
(window as unknown as { jarvisLastText?: string }).jarvisLastText = lastAssistantText;
