import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  protocol,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Caption,
  ChatEvent,
  EnrollResult,
  SceneDocument,
  SceneEvent,
  ScenePatch,
  SetupEvent,
  StatusInfo,
  VerifyResult,
} from '../shared/types';
import { initLogger, log } from './logger';
import { dataDir, resourceRoot } from './paths';
import {
  getApiKey,
  loadSettings,
  patchSettings,
  publicSettings,
  setApiKey,
} from './store';
import { cachedAppList, scanApps } from './actions/apps';
import { clearMemory, notesFile, openSettingsPage } from './actions/system';
import {
  cancelTranscription,
  downloadAccurateModel,
  hasAccurateModel,
  transcribe,
  whisperStatus,
} from './audio/stt';
import { transcribeCloud } from './audio/cloudStt';
import { cancelEdgeSynthesis, listEdgeVoices, synthesizeEdge } from './audio/tts';
import {
  cancelPocketSynthesis,
  disposePocket,
  prewarmPocket,
  pocketStatus,
  synthesizePocket,
} from './audio/pocketTts';
import { cosine, embed, enroll } from './audio/speaker';
import { systemStats, weatherInfo } from './telemetry';
import { deleteScene, listScenes, loadScene, sanitizeScene, saveScene } from './scenes';
import { importModel, listModelFiles, listModelTextures, modelFilePath } from './models';
import { Agent } from './llm/agent';
import { listModels } from './llm/client';
import { ollamaStatus, runSetup, testProvider } from './integrations';
import type { SceneToolBridge } from './llm/tools';

// Keep this release copy isolated from the original Jarvis installation.
app.setPath('userData', path.join(app.getPath('appData'), 'Jarvis-Second'));
app.setAppUserModelId('com.manolis.jarvis.second');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let win: BrowserWindow | null = null;
let mini: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let hiddenAtLaunch = process.argv.includes('--hidden');
let mainSettingsOpen = false;
let miniPosOverride: { x: number; y: number } | null = null;
let closedCompletely = false;
let miniCaptionOn = false;
let activeScene: SceneDocument | null = null;
let closePromptOpen = false;
let closePromptTimer: ReturnType<typeof setTimeout> | null = null;

const MINI_SIZES = { small: 104, medium: 128, large: 160 };
const MINI_CAPTION_WIDTH = 316;

const startHidden = hiddenAtLaunch;

initLogger();

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function send(channel: string, payload?: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function toFloat32(data: unknown): Float32Array {
  if (data instanceof ArrayBuffer) return new Float32Array(data);
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Float32Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
  }
  if (Buffer.isBuffer(data)) return new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  throw new Error('Invalid audio payload');
}

function assertAudio(data: unknown): Float32Array {
  const pcm = toFloat32(data);
  if (pcm.length > 16000 * 60) throw new Error('Recording too long');
  return pcm;
}

function showWindow(openSettings = false): void {
  if (!win) return;
  closedCompletely = false;
  hideMini();
  if (win.isMinimized()) win.restore();
  const s = loadSettings();
  if (win.isFullScreen() !== s.ui.fullscreen) win.setFullScreen(s.ui.fullscreen);
  win.show();
  win.focus();
  if (openSettings) send('ui:open-settings');
}

function toggleWindow(): void {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) win.hide();
  else showWindow();
}

function iconPath(): string {
  const p = path.join(resourceRoot(), 'icon.png');
  return fs.existsSync(p) ? p : '';
}

/* ------------------------------------------------------------------ */
/* 3D scene bridge (main-process state + renderer events)              */
/* ------------------------------------------------------------------ */

function mergeScenePatch(patch: ScenePatch): SceneDocument | null {
  const base = patch.doc
    ? sanitizeScene(patch.doc)
    : activeScene
      ? sanitizeScene(structuredClone(activeScene), activeScene.name)
      : null;
  if (!base) return null;

  if (patch.replace) base.objects = [];
  if (typeof patch.name === 'string' && patch.name.trim()) base.name = patch.name.trim().slice(0, 60);
  if (typeof patch.description === 'string') base.description = patch.description.trim().slice(0, 240);
  if (typeof patch.background === 'string') base.background = patch.background;
  if (typeof patch.autoRotate === 'boolean') base.autoRotate = patch.autoRotate;
  if (patch.camera) {
    base.camera = {
      position: patch.camera.position ?? base.camera?.position,
      target: patch.camera.target ?? base.camera?.target,
    };
  }

  if (patch.remove?.length) {
    if (patch.remove.includes('all') || patch.remove.includes('*')) {
      base.objects = [];
    } else {
      const remove = new Set(patch.remove);
      base.objects = base.objects.filter((object) => !remove.has(object.id));
    }
  }

  if (patch.add?.length) {
    for (let i = 0; i < patch.add.length; i++) {
      const addition = sanitizeScene({ objects: [patch.add[i]] }, base.name).objects[0];
      if (!addition) continue;
      let id = addition.id;
      let n = 1;
      while (base.objects.some((object) => object.id === id)) {
        id = `${addition.id}-${n++}`;
      }
      base.objects.push({ ...addition, id });
    }
  }

  if (patch.update?.length) {
    for (const change of patch.update) {
      const targets = change.id
        ? base.objects.filter((object) => object.id === change.id)
        : base.objects.slice();
      for (const object of targets) {
        if (change.color !== undefined) object.color = change.color;
        if (change.position !== undefined) object.position = change.position;
        if (change.rotation !== undefined) object.rotation = change.rotation;
        if (change.scale !== undefined) object.scale = change.scale;
        if (change.emissive !== undefined) object.emissive = change.emissive;
        if (change.emissiveIntensity !== undefined) object.emissiveIntensity = change.emissiveIntensity;
        if (change.opacity !== undefined) object.opacity = change.opacity;
        if (change.wireframe !== undefined) object.wireframe = change.wireframe;
        if (change.spin !== undefined) object.spin = change.spin;
        if (change.label !== undefined) object.label = change.label;
      }
    }
  }

  return sanitizeScene(base, base.name);
}

const sceneBridge: SceneToolBridge = {
  current: () => activeScene,
  show: (doc) => {
    activeScene = sanitizeScene(doc, doc.name);
    const event: SceneEvent = { action: 'show', doc: activeScene };
    send('scene:event', event);
  },
  patch: (patch) => {
    const next = mergeScenePatch(patch);
    if (!next) return;
    activeScene = next;
    const event: SceneEvent = { action: 'patch', patch };
    send('scene:event', event);
  },
  close: () => {
    activeScene = null;
    const event: SceneEvent = { action: 'close' };
    send('scene:event', event);
  },
  save: (name) => {
    if (!activeScene) return { ok: false, error: 'No scene is open' };
    const result = saveScene(activeScene, name);
    if (result.ok && result.name) {
      activeScene = { ...activeScene, name: result.name, savedAt: new Date().toISOString() };
    }
    return result;
  },
  load: (name) => {
    const result = loadScene(name);
    if (!result.ok || !result.doc) return { ok: false, error: result.error };
    activeScene = result.doc;
    const event: SceneEvent = { action: 'show', doc: activeScene };
    send('scene:event', event);
    return { ok: true };
  },
};

/* ------------------------------------------------------------------ */
/* closing                                                             */
/* ------------------------------------------------------------------ */

function closeCompletely(): void {
  closedCompletely = true;
  miniCaptionOn = false;
  hideMini();
  win?.hide();
  log('hidden completely (Ctrl+J brings it back)');
}

function clearClosePrompt(): void {
  closePromptOpen = false;
  if (closePromptTimer) {
    clearTimeout(closePromptTimer);
    closePromptTimer = null;
  }
}

function finishClose(action: 'orb' | 'close', remember: boolean): boolean {
  clearClosePrompt();
  if (action === 'orb') {
    // The compact orb window is only shown while compact mode is enabled.
    // Choosing it in the close prompt should activate that mode even when the
    // user normally uses the full dashboard.
    patchSettings({ ui: { compact: true, ...(remember ? { closeAction: action } : {}) } });
    applyUiSettings();
    send('settings:changed', publicSettings());
    collapseToMini();
  } else {
    if (remember) {
      patchSettings({ ui: { closeAction: action } });
      send('settings:changed', publicSettings());
    }
    closeCompletely();
  }
  return true;
}

/**
 * Native fallback used when the HUD cannot draw its own prompt. The HUD modal
 * is preferred because the dashboard is frameless and fullscreen, and a native
 * box can be easy to miss on an always-on-top window.
 */
async function nativeClosePrompt(): Promise<boolean> {
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    title: 'Close Jarvis',
    message: 'Close Jarvis completely, or keep it in the bottom-right corner?',
    detail:
      '“Bottom-right corner” shrinks Jarvis to the floating orb. “Close completely” hides both windows — press Ctrl+J (or use the tray icon) to bring it back.',
    buttons: ['Bottom-right corner', 'Close completely', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    checkboxLabel: 'Remember my choice',
    checkboxChecked: false,
  };

  // Parent the dialog to the window: Jarvis is always-on-top, so an unparented
  // message box can end up hidden behind it.
  const box = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);

  if (box.response === 2) return false;
  return finishClose(box.response === 0 ? 'orb' : 'close', box.checkboxChecked);
}

async function requestClose(): Promise<boolean> {
  const s = loadSettings();
  if (s.ui.closeAction === 'orb') {
    collapseToMini();
    return true;
  }
  if (s.ui.closeAction === 'close') {
    closeCompletely();
    return true;
  }
  if (closePromptOpen) return false;

  const canAskHud =
    !!win && !win.isDestroyed() && win.isVisible() && !win.webContents.isLoading();
  if (canAskHud) {
    closePromptOpen = true;
    win!.webContents.send('window:close-prompt');
    // If the renderer never acknowledges the prompt (crashed or wedged), fall
    // back to the native dialog rather than leaving the close button dead.
    closePromptTimer = setTimeout(() => {
      if (!closePromptOpen) return;
      closePromptOpen = false;
      closePromptTimer = null;
      void nativeClosePrompt();
    }, 4000);
    return true;
  }
  return nativeClosePrompt();
}

function answerClosePrompt(action: unknown, remember: unknown): boolean {
  if (action === 'cancel') {
    clearClosePrompt();
    return false;
  }
  if (action !== 'orb' && action !== 'close') return false;
  return finishClose(action, remember === true);
}

function acknowledgeClosePrompt(): void {
  if (closePromptTimer) {
    clearTimeout(closePromptTimer);
    closePromptTimer = null;
  }
}

/* ------------------------------------------------------------------ */
/* window                                                              */
/* ------------------------------------------------------------------ */

function createWindow(): void {
  const s = loadSettings();
  const work = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.max(1024, work.width),
    height: Math.max(640, work.height),
    minWidth: 960,
    minHeight: 620,
    frame: false,
    backgroundColor: '#040911',
    show: false,
    resizable: true,
    maximizable: true,
    fullscreenable: true,
    autoHideMenuBar: true,
    title: 'Jarvis',
    alwaysOnTop: s.ui.alwaysOnTop,
    icon: iconPath() || undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Keep the main log useful when the HUD fails to boot: a blank dashboard
  // used to be invisible in the logs.
  win.webContents.on('did-finish-load', () => log('renderer loaded'));
  win.webContents.on('did-fail-load', (_e, code, description, url) =>
    log('renderer failed to load', code, description, url),
  );
  win.webContents.on('render-process-gone', (_e, details) => log('renderer gone', details.reason));
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (Number(level) >= 2) log('renderer console', message, `${sourceId}:${line}`);
  });

  win.once('ready-to-show', () => {
    if (!startHidden) {
      if (s.ui.fullscreen) win?.setFullScreen(true);
      win?.show();
      win?.focus();
      win?.webContents.invalidate();
    }
  });

  // Some Windows GPU/RDP setups leave stale tiles behind when the window is
  // de-occluded. A full repaint on focus/restore keeps the HUD crisp.
  win.on('focus', () => win?.webContents.invalidate());
  win.on('restore', () => win?.webContents.invalidate());
  win.on('show', () => win?.webContents.invalidate());

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault();
      if (!win) return;
      const next = !win.isFullScreen();
      win.setFullScreen(next);
      patchSettings({ ui: { fullscreen: next } });
      send('settings:changed', publicSettings());
    }
  });

  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      void requestClose();
    }
  });

  win.on('blur', () => {
    if (loadSettings().ui.hideOnBlur) win?.hide();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });

  win.webContents.on('render-process-gone', (_e, details) => log('renderer gone', details.reason));
}

/* ------------------------------------------------------------------ */
/* compact orb window                                                  */
/* ------------------------------------------------------------------ */

function createMiniWindow(): void {
  const s = loadSettings();
  const base = MINI_SIZES[s.ui.compactSize] ?? MINI_SIZES.medium;
  mini = new BrowserWindow({
    width: base,
    height: base + 24,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    alwaysOnTop: true,
    focusable: true,
    title: 'Jarvis',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  mini.setAlwaysOnTop(true, 'floating');
  mini.setMenu(null);
  mini.loadFile(path.join(__dirname, 'renderer', 'mini.html'));
  mini.on('closed', () => {
    mini = null;
  });
  mini.webContents.on('did-finish-load', () => {
    sendMiniConfig();
    positionMini();
  });
  mini.webContents.on('render-process-gone', (_e, d) => log('mini renderer gone', d.reason));
}

function sendMiniConfig(): void {
  if (!mini || mini.isDestroyed()) return;
  const s = loadSettings();
  mini.webContents.send('mini:config', {
    anchor: s.ui.compactAnchor,
    orb: MINI_SIZES[s.ui.compactSize] ?? MINI_SIZES.medium,
  });
}

function miniFrame(): { w: number; h: number; orb: number } {
  const s = loadSettings();
  const orb = MINI_SIZES[s.ui.compactSize] ?? MINI_SIZES.medium;
  return {
    w: miniCaptionOn ? orb + MINI_CAPTION_WIDTH : orb,
    h: orb + 24,
    orb,
  };
}

/** Resize for the caption without moving the orb on screen. */
function resizeMiniForCaption(): void {
  if (!mini || mini.isDestroyed() || !mini.isVisible()) return;
  const s = loadSettings();
  const [x, y] = mini.getPosition();
  const [oldW, oldH] = mini.getSize();
  const { w, h } = miniFrame();
  if (oldW === w && oldH === h) return;
  const right = s.ui.compactAnchor.endsWith('right');
  const bottom = s.ui.compactAnchor.startsWith('bottom');
  const wa = currentWorkArea();
  const nx = right ? x + oldW - w : x;
  const ny = bottom ? y + oldH - h : y;
  const clampedX = Math.min(wa.x + wa.width - w, Math.max(wa.x, nx));
  const clampedY = Math.min(wa.y + wa.height - h, Math.max(wa.y, ny));
  miniPosOverride = { x: clampedX, y: clampedY };
  mini.setBounds({ x: Math.round(clampedX), y: Math.round(clampedY), width: w, height: h });
}

function currentWorkArea(): Electron.Rectangle {
  try {
    const pt = screen.getCursorScreenPoint();
    return screen.getDisplayNearestPoint(pt).workArea;
  } catch {
    return screen.getPrimaryDisplay().workArea;
  }
}

function positionMini(): void {
  if (!mini || mini.isDestroyed()) return;
  const s = loadSettings();
  const { w, h } = miniFrame();
  const [cw, ch] = mini.getSize();
  if (cw !== w || ch !== h) mini.setSize(w, h);

  if (miniPosOverride) {
    const wa = currentWorkArea();
    const x = Math.min(wa.x + wa.width - w, Math.max(wa.x, miniPosOverride.x));
    const y = Math.min(wa.y + wa.height - h, Math.max(wa.y, miniPosOverride.y));
    mini.setPosition(Math.round(x), Math.round(y));
    return;
  }

  const wa = currentWorkArea();
  const margin = 18;
  const right = s.ui.compactAnchor.endsWith('right');
  const bottom = s.ui.compactAnchor.startsWith('bottom');
  const x = right ? wa.x + wa.width - w - margin : wa.x + margin;
  const y = bottom ? wa.y + wa.height - h - margin : wa.y + margin;
  mini.setPosition(Math.round(x), Math.round(y));
}

function showMini(): void {
  if (!mini || mini.isDestroyed()) return;
  positionMini();
  mini.showInactive();
  mini.setAlwaysOnTop(true, 'floating');
  log('mini shown', mini.getBounds());
}

function hideMini(): void {
  if (mini && !mini.isDestroyed() && mini.isVisible()) {
    mini.hide();
    log('mini hidden');
  }
  if (miniCaptionOn) {
    miniCaptionOn = false;
    if (mini && !mini.isDestroyed()) mini.webContents.send('ui:caption', { role: 'assistant', text: '' });
  }
}

function collapseToMini(): void {
  if (!loadSettings().ui.compact) return;
  closedCompletely = false;
  showMini();
  if (win && win.isVisible()) win.hide();
}

function expandFromMini(): void {
  hideMini();
  showWindow();
}

function moveMiniBy(dx: unknown, dy: unknown): void {
  if (!mini || mini.isDestroyed()) return;
  const x = Number(dx);
  const y = Number(dy);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const [wx, wy] = mini.getPosition();
  const [ww, wh] = mini.getSize();
  const wa = currentWorkArea();
  const nx = Math.min(wa.x + wa.width - ww, Math.max(wa.x, wx + Math.round(x)));
  const ny = Math.min(wa.y + wa.height - wh, Math.max(wa.y, wy + Math.round(y)));
  miniPosOverride = { x: nx, y: ny };
  mini.setPosition(nx, ny);
}

function showMiniMenu(): void {
  if (!mini) return;
  const menu = Menu.buildFromTemplate([
    { label: 'Talk to Jarvis', click: () => send('hotkey:talk') },
    { label: 'Open Jarvis', click: () => expandFromMini() },
    { label: 'Settings…', click: () => { expandFromMini(); send('ui:open-settings'); } },
    { type: 'separator' },
    { label: 'Hide completely', click: () => closeCompletely() },
    {
      label: 'Turn off orb mode',
      click: () => {
        patchSettings({ ui: { compact: false } });
        hideMini();
        showWindow();
        send('settings:changed', publicSettings());
      },
    },
    { label: 'Quit Jarvis', click: () => quitApp() },
  ]);
  menu.popup({ window: mini });
}

/* ------------------------------------------------------------------ */
/* tray + hotkeys                                                      */
/* ------------------------------------------------------------------ */

function createTray(): void {
  const p = iconPath();
  const img = p ? nativeImage.createFromPath(p).resize({ width: 16, height: 16 }) : nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip('Jarvis — Ctrl+J to talk');
  const menu = Menu.buildFromTemplate([
    { label: 'Show Jarvis', click: () => showWindow() },
    { label: 'Orb only', click: () => { if (!loadSettings().ui.compact) { patchSettings({ ui: { compact: true } }); send('settings:changed', publicSettings()); } collapseToMini(); } },
    { label: 'Talk now', click: () => { if (loadSettings().ui.compact) showMini(); else showWindow(); send('hotkey:talk'); } },
    { label: 'Settings…', click: () => showWindow(true) },
    { type: 'separator' },
    { label: 'Quit Jarvis', click: () => quitApp() },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => toggleWindow());
}

/** Bring whichever surface is active (orb or full window) forward for a hotkey. */
function surfaceForHotkey(label: string, orbOnly = false): void {
  const orbMode = loadSettings().ui.compact && !mainSettingsOpen;
  // After "Close completely" the whole point of a hotkey is to bring Jarvis
  // back, so show something even if it was hidden.
  if (closedCompletely || !win?.isVisible()) {
    closedCompletely = false;
    if (orbOnly && orbMode) {
      log(`${label} hotkey -> orb`);
      showMini();
    } else {
      log(`${label} hotkey -> reopen window`);
      showWindow();
    }
  } else if (orbMode) {
    log(`${label} hotkey -> orb`);
    showMini();
  } else {
    log(`${label} hotkey -> window`);
    showWindow();
  }
}

function registerHotkeys(): void {
  globalShortcut.unregisterAll();
  const s = loadSettings();
  const result: {
    talk: boolean;
    settings: boolean;
    conversation: boolean;
    error?: string;
    note?: string;
  } = { talk: false, settings: false, conversation: false };

  const onConversation = () => {
    surfaceForHotkey('conversation', true);
    send('hotkey:conversation');
  };

  try {
    result.talk = globalShortcut.register(s.hotkeys.talk, () => {
      surfaceForHotkey('talk');
      send('hotkey:talk');
    });
  } catch (err) {
    result.error = `Talk hotkey invalid: ${(err as Error).message}`;
  }
  try {
    result.settings = globalShortcut.register(s.hotkeys.settings, () => showWindow(true));
  } catch (err) {
    result.error = (result.error ? result.error + ' ' : '') + `Settings hotkey invalid: ${(err as Error).message}`;
  }

  // Ctrl+Shift+J is a popular shortcut and some vendor utilities (Razer,
  // ASUS, Logitech…) claim it globally. Windows then refuses to hand it to
  // us, so try the preferred combo and fall back to a nearby one.
  let conversationKey = s.hotkeys.conversation;
  try {
    result.conversation = globalShortcut.register(conversationKey, onConversation);
  } catch {
    result.conversation = false;
  }
  if (!result.conversation) {
    for (const alt of ['Control+Shift+Space', 'Control+Shift+H', 'Control+Shift+L']) {
      if (alt === conversationKey) continue;
      let ok = false;
      try {
        ok = globalShortcut.register(alt, onConversation);
      } catch {
        ok = false;
      }
      if (ok) {
        result.conversation = true;
        const note = `“${conversationKey}” is used by another app, so conversation mode is on “${alt}”. You can change it in Settings → Hotkeys.`;
        result.note = note;
        conversationKey = alt;
        // Persist the working combo so the settings page shows the real key.
        patchSettings({ hotkeys: { conversation: alt } });
        send('settings:changed', publicSettings());
        log('conversation hotkey fallback', note);
        break;
      }
    }
  }

  if (!result.talk) result.error = (result.error ? result.error + ' ' : '') + `Could not register "${s.hotkeys.talk}" (already used by another app?).`;
  if (!result.settings) result.error = (result.error ? result.error + ' ' : '') + `Could not register "${s.hotkeys.settings}".`;
  if (!result.conversation)
    result.error =
      (result.error ? result.error + ' ' : '') + `Could not register "${s.hotkeys.conversation}".`;
  log('hotkeys', result);
  send('hotkeys:status', result);
}

function applyUiSettings(): void {
  const s = loadSettings();
  if (win) {
    win.setAlwaysOnTop(s.ui.alwaysOnTop);
    if (win.isVisible() && win.isFullScreen() !== s.ui.fullscreen) {
      win.setFullScreen(s.ui.fullscreen);
    }
  }
  sendMiniConfig();
  if (s.ui.compact) {
    if (mini && !mini.isDestroyed()) positionMini();
  } else {
    hideMini();
  }
  try {
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: s.ui.launchAtLogin, args: ['--hidden'] });
    } else {
      app.setLoginItemSettings({
        openAtLogin: s.ui.launchAtLogin,
        path: process.execPath,
        args: [app.getAppPath(), '--hidden'],
      });
    }
  } catch (err) {
    log('login item failed', err);
  }
}

function quitApp(): void {
  quitting = true;
  globalShortcut.unregisterAll();
  cancelTranscription();
  app.quit();
}

/* ------------------------------------------------------------------ */
/* agent                                                               */
/* ------------------------------------------------------------------ */

const agent = new Agent(
  { getSettings: () => loadSettings(), getApps: () => cachedAppList(), scene: sceneBridge },
  () => getApiKey(),
  (e: ChatEvent) => send('chat:event', e),
);

async function statusInfo(): Promise<StatusInfo> {
  const ws = whisperStatus();
  const ollama = await ollamaStatus();
  return {
    whisperInstalled: ws.installed,
    whisperModel: ws.model,
    ollamaReachable: ollama.reachable,
    ollamaModels: ollama.models,
    appCount: cachedAppList().length,
    version: app.getVersion(),
    dataDir: dataDir(),
  };
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

function registerIpc(): void {
  ipcMain.handle('settings:get', () => publicSettings());

  ipcMain.handle('settings:patch', (_e, patch: unknown, apiKey?: string) => {
    const before = loadSettings();
    const hotkeysChanged =
      JSON.stringify(before.hotkeys) !== JSON.stringify({ ...before.hotkeys, ...(patch as { hotkeys?: object })?.hotkeys });
    let next = patchSettings(patch, typeof apiKey === 'string' ? { apiKey } : undefined);
    if (before.ui.compactAnchor !== next.ui.compactAnchor || before.ui.compactSize !== next.ui.compactSize) {
      miniPosOverride = null;
    }
    registerHotkeys();
    applyUiSettings();
    // registerHotkeys() may have replaced a blocked hotkey with a fallback,
    // so re-read instead of echoing the pre-fallback snapshot to the UI.
    next = publicSettings();
    send('settings:changed', next);
    if (before.ui.compact && !next.ui.compact) {
      miniCaptionOn = false;
      hideMini();
      if (win && !win.isVisible()) showWindow();
    }
    log('settings patched', JSON.stringify(patch).slice(0, 300), hotkeysChanged ? '(hotkeys changed)' : '');
    return next;
  });

  ipcMain.handle('api-key:set', (_e, key: string) => {
    setApiKey(typeof key === 'string' ? key : '');
    return publicSettings();
  });

  ipcMain.handle('apps:list', async (_e, force: unknown) => scanApps(force === true));

  ipcMain.handle('status:get', () => statusInfo());

  ipcMain.handle('voice:verify', (_e, data: unknown): VerifyResult => {
    const s = loadSettings();
    if (!s.speaker.enabled) return { ok: true, score: 1, skipped: true };
    if (!s.speaker.profile) return { ok: true, score: 1, skipped: true, reason: 'No voice profile enrolled yet' };
    const pcm = assertAudio(data);
    const e = embed(pcm, 16000);
    if (!e.ok) return { ok: false, score: 0, reason: e.reason };
    const score = cosine(e.vector, s.speaker.profile.vector);
    return { ok: score >= s.speaker.threshold, score, reason: score >= s.speaker.threshold ? undefined : 'Voice not recognized' };
  });

  ipcMain.handle('voice:test', (_e, data: unknown): VerifyResult => {
    const s = loadSettings();
    if (!s.speaker.profile) return { ok: false, score: 0, reason: 'No voice profile enrolled yet' };
    const e = embed(assertAudio(data), 16000);
    if (!e.ok) return { ok: false, score: 0, reason: e.reason };
    const score = cosine(e.vector, s.speaker.profile.vector);
    return { ok: score >= s.speaker.threshold, score, reason: `Threshold ${Math.round(s.speaker.threshold * 100)}%` };
  });

  ipcMain.handle('voice:enroll', (_e, samples: unknown): EnrollResult => {
    if (!Array.isArray(samples) || !samples.length) return { ok: false, message: 'No samples received' };
    const pcmList = samples.map((s) => assertAudio(s));
    const result = enroll(pcmList, 16000);
    if (!result.ok || !result.vector) return { ok: false, message: result.message };
    patchSettings({
      speaker: {
        profile: {
          vector: result.vector,
          samples: pcmList.length,
          createdAt: new Date().toISOString(),
          quality: result.quality || 0,
        },
      },
    });
    log('voice profile enrolled', `${pcmList.length} samples, quality ${result.quality?.toFixed(3)}`);
    return { ok: true, message: result.message, quality: result.quality, samples: pcmList.length };
  });

  ipcMain.handle('voice:clear', () => {
    patchSettings({ speaker: { profile: null } });
    return publicSettings();
  });

  ipcMain.handle('stt:transcribe', async (_e, data: unknown) => {
    const pcm = assertAudio(data);
    const s = loadSettings();
    const key = getApiKey();
    const preferCloud = s.voice.sttProvider === 'cloud' || s.voice.sttProvider === 'auto';
    if (preferCloud && key) {
      const cloud = await transcribeCloud(pcm, key, s.ai.online.baseUrl);
      if (cloud.ok) return cloud;
      log('cloud transcription unavailable, falling back to local', cloud.error);
      if (s.voice.sttProvider === 'cloud') return cloud;
    }
    return transcribe(pcm, 16000);
  });
  ipcMain.handle('stt:cancel', () => cancelTranscription());
  ipcMain.handle('stt:model-status', () => ({
    installed: hasAccurateModel(),
    activeModel: whisperStatus().model,
    engineInstalled: whisperStatus().installed,
  }));
  ipcMain.handle('stt:model-download', async (e) => {
    const sender = e.sender;
    return downloadAccurateModel((received, total) => {
      if (!sender.isDestroyed()) sender.send('stt:model-progress', { received, total });
    });
  });

  ipcMain.handle('system:stats', () => systemStats());
  ipcMain.handle('weather:get', (_e, force: unknown) => weatherInfo(force === true));

  ipcMain.handle('scenes:list', () => listScenes());
  ipcMain.handle('scenes:save', (_e, doc: unknown, name: unknown) => {
    const result = saveScene(doc, name);
    if (result.ok) activeScene = sanitizeScene(doc, result.name);
    return result;
  });
  ipcMain.handle('scenes:load', (_e, name: unknown) => {
    const result = loadScene(name);
    if (result.ok && result.doc) {
      activeScene = result.doc;
      send('scene:event', { action: 'show', doc: result.doc } satisfies SceneEvent);
    }
    return result;
  });
  ipcMain.handle('scenes:delete', (_e, name: unknown) => deleteScene(name));
  ipcMain.handle('models:list', () => listModelFiles());
  ipcMain.handle('models:textures', (_e, file: unknown) => listModelTextures(file));
  ipcMain.handle('models:import', () => importModel());
  ipcMain.on('scene:sync', (_e, doc: unknown) => {
    try {
      activeScene = sanitizeScene(doc);
    } catch (err) {
      log('scene sync failed', err);
    }
  });
  ipcMain.on('scene:closed', () => {
    activeScene = null;
  });

  ipcMain.handle('conversation:export', async (_e, text: unknown) => {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'Nothing to export' };
    try {
      const dir = path.join(dataDir(), 'exports');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = path.join(dir, `jarvis-conversation-${stamp}.md`);
      fs.writeFileSync(file, text.slice(0, 500_000), 'utf8');
      shell.showItemInFolder(file);
      log('conversation exported', file);
      return { ok: true, path: file };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('tts:voices', async (_e, force: unknown) => {
    try {
      return { ok: true, voices: await listEdgeVoices(force === true) };
    } catch (err) {
      log('edge voices failed', (err as Error).message);
      return { ok: false, voices: [], error: (err as Error).message };
    }
  });

  ipcMain.handle('tts:status', () => pocketStatus());

  ipcMain.handle('tts:synth', async (_e, text: unknown, voice: unknown, rate: unknown) => {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'Nothing to say' };
    const line = text.slice(0, 2000);
    const settings = loadSettings();
    if (settings.voice.ttsProvider === 'pocket') {
      try {
        const audio = await synthesizePocket(line);
        return { ok: true, audio, mime: 'audio/wav', provider: 'pocket' };
      } catch (err) {
        // Never go silent: fall back to the neural Edge voice, then Windows.
        const message = (err as Error).message;
        log('pocket speech failed', message);
        if (/cancelled/i.test(message)) return { ok: false, error: message };
      }
    }
    try {
      const audio = await synthesizeEdge(
        line,
        typeof voice === 'string' ? voice : '',
        Number(rate) || 1,
      );
      return { ok: true, audio, mime: 'audio/mpeg', provider: 'edge' };
    } catch (err) {
      log('edge speech failed', (err as Error).message);
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('tts:cancel', () => {
    cancelEdgeSynthesis();
    cancelPocketSynthesis();
  });

  ipcMain.handle('chat:send', (_e, text: string) => {
    if (typeof text !== 'string' || !text.trim()) return;
    void agent.ask(text);
  });
  ipcMain.handle('chat:reset', () => {
    agent.reset();
    clearMemory();
  });

  ipcMain.handle('ai:test', (_e, kind: unknown) => testProvider(kind === 'offline' ? 'offline' : 'online'));

  ipcMain.handle('llm:models', async (_e, payload: unknown) => {
    const s = loadSettings();
    const p = (payload ?? {}) as { baseUrl?: string; apiKey?: string };
    const baseUrl = typeof p.baseUrl === 'string' && p.baseUrl.trim() ? p.baseUrl.trim() : s.ai.online.baseUrl;
    const key = typeof p.apiKey === 'string' && p.apiKey.trim() ? p.apiKey.trim() : getApiKey();
    if (!key && /groq\.com/i.test(baseUrl)) throw new Error('Add your API key first, then press Load models.');
    return listModels(baseUrl, key);
  });

  ipcMain.handle('setup:run', async (e, kind: unknown) => {
    if (kind !== 'whisper' && kind !== 'ollama') throw new Error('Unknown installer');
    const sender = e.sender;
    const result = await runSetup(kind, (ev: SetupEvent) => {
      if (!sender.isDestroyed()) sender.send('setup:event', ev);
    });
    if (kind === 'whisper') {
      const st = whisperStatus();
      result.ok = result.ok && st.installed;
    }
    if (sender.isDestroyed()) return result;
    sender.send('setup:event', { kind, ok: result.ok, message: result.message });
    return result;
  });

  ipcMain.handle('setup:probe', async () => {
    const ws = whisperStatus();
    const o = await ollamaStatus();
    return {
      whisper: { installed: ws.installed, model: ws.model },
      ollama: o,
    };
  });

  ipcMain.handle('window:hide', () => win?.hide());
  ipcMain.handle('window:minimize', () => win?.minimize());
  ipcMain.handle('window:show', () => showWindow());
  ipcMain.handle('window:toggle-fullscreen', () => {
    if (!win) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    patchSettings({ ui: { fullscreen: next } });
    send('settings:changed', publicSettings());
    return next;
  });
  ipcMain.handle('window:close-request', () => requestClose());
  ipcMain.handle('window:close-choice', (_e, action: unknown, remember: unknown) =>
    answerClosePrompt(action, remember),
  );
  ipcMain.on('window:close-prompt-ack', () => acknowledgeClosePrompt());
  ipcMain.handle('ui:collapse', () => {
    collapseToMini();
    return true;
  });
  ipcMain.handle('ui:expand', () => {
    expandFromMini();
    return true;
  });
  ipcMain.on('ui:settings-open', (_e, value: unknown) => {
    mainSettingsOpen = !!value;
  });
  ipcMain.on('ui:state', (_e, data: unknown) => {
    if (mini && !mini.isDestroyed() && mini.isVisible()) mini.webContents.send('ui:state', data);
  });
  ipcMain.on('ui:caption', (_e, data: unknown) => {
    const d = (data ?? {}) as Partial<Caption>;
    const text = typeof d.text === 'string' ? d.text.trim().slice(0, 600) : '';
    const role: Caption['role'] = d.role === 'user' || d.role === 'system' ? d.role : 'assistant';
    miniCaptionOn = text.length > 0;
    log('caption', role, text.length, 'miniOn=' + miniCaptionOn, 'winVisible=' + !!win?.isVisible());
    if (!mini || mini.isDestroyed()) return;
    // Only summon the orb when it is the active surface: orb mode on, chat
    // window hidden, and not deliberately closed.
    const orbIsActive = loadSettings().ui.compact && !win?.isVisible() && !closedCompletely;
    if (miniCaptionOn && !mini.isVisible() && orbIsActive) {
      positionMini();
      mini.showInactive();
    }
    mini.webContents.send('ui:caption', { role, text });
    resizeMiniForCaption();
  });
  ipcMain.on('mini:toggle-talk', () => {
    send('hotkey:talk');
  });
  ipcMain.on('mini:context', () => showMiniMenu());
  ipcMain.on('mini:move-by', (_e, d: { dx?: number; dy?: number } | undefined) => {
    if (!d) return;
    moveMiniBy(d.dx, d.dy);
  });
  ipcMain.handle('app:quit', () => quitApp());
  ipcMain.handle('app:open-data', () => shell.openPath(dataDir()));
  ipcMain.handle('app:open-logs', () => shell.openPath(path.join(dataDir(), 'logs')));
  ipcMain.handle('app:open-notes', async () => {
    const f = notesFile();
    if (!fs.existsSync(f)) fs.writeFileSync(f, '# Jarvis notes\n\n', 'utf8');
    return shell.openPath(f);
  });
  ipcMain.handle('settings:open-windows', (_e, page: string) => openSettingsPage(typeof page === 'string' ? page : 'home'));
}

/* ------------------------------------------------------------------ */
/* lifecycle                                                           */
/* ------------------------------------------------------------------ */

app.on('second-instance', () => showWindow());

// Custom scheme used to stream imported .glb/.gltf files to the 3D viewer.
// Must be declared before the app is ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'jarvis-model',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: true },
  },
]);

app.whenReady().then(async () => {
  // requestSingleInstanceLock() above already told this process to quit; on
  // Windows the whenReady callback can still fire. Without this guard a second
  // launch would register hotkeys, fail, and overwrite the real hotkeys in
  // settings before exiting.
  if (!gotLock) return;

  log('starting Jarvis', app.getVersion(), app.isPackaged ? '(packaged)' : '(dev)');

  protocol.handle('jarvis-model', (request) => {
    try {
      const url = new URL(request.url);
      const file = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      const full = modelFilePath(file);
      if (!full) return new Response('Model not found', { status: 404 });
      const data = fs.readFileSync(full);
      const ext = path.extname(full).toLowerCase();
      const type =
        ext === '.gltf'
          ? 'model/gltf+json'
          : ext === '.glb'
            ? 'model/gltf-binary'
            : ext === '.png'
              ? 'image/png'
              : ext === '.jpg' || ext === '.jpeg'
                ? 'image/jpeg'
                : ext === '.webp'
                  ? 'image/webp'
                  : ext === '.ktx2'
                    ? 'image/ktx2'
                    : 'application/octet-stream';
      return new Response(new Uint8Array(data), {
        headers: {
          'content-type': type,
          'access-control-allow-origin': '*',
          'cache-control': 'no-cache',
        },
      });
    } catch (err) {
      log('model protocol failed', err);
      return new Response('Model error', { status: 500 });
    }
  });

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');

  registerIpc();
  createWindow();
  createMiniWindow();
  createTray();
  registerHotkeys();
  applyUiSettings();
  hiddenAtLaunch = false;

  scanApps()
    .then((apps) => send('apps:updated', apps.length))
    .catch((err) => log('initial app scan failed', err));

  if (startHidden && Notification.isSupported()) {
    new Notification({ title: 'Jarvis is running', body: 'Press Ctrl+J to talk, or Ctrl+Alt+J for settings.' }).show();
  }

  // Warm the cloned voice so the first spoken reply starts quickly.
  setTimeout(() => {
    const voice = loadSettings().voice;
    if (voice.tts && voice.ttsProvider === 'pocket') prewarmPocket();
  }, 2500);

  app.on('activate', () => showWindow());
});

app.on('window-all-closed', () => {
  // Keep running in the tray.
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  disposePocket();
});

process.on('uncaughtException', (err) => log('uncaught', err));
process.on('unhandledRejection', (err) => log('unhandled rejection', err));
